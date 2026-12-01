import argparse
import csv
import json
import math
import re
import statistics
from collections import defaultdict
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo

metrics = {
    'click_ms': lambda s: s['clickToReadableMs'],
    'http_ms': lambda s: s['httpReadUnionMs'],
    'api_http_ms': lambda s: s['apiHttpUnionMs'],
    'pg_read_ms': lambda s: s['pgReadUnionMs'],
    'pg_query_ms': lambda s: s['pgQueryUnionMs'],
    'pg_pool_ms': lambda s: s['pgPoolUnionMs'],
    'api_requests': lambda s: len(s['apiRequests']),
    'file_requests': lambda s: len(s['files']),
    'db_queries': lambda s: s['queryCount'],
    'db_rows': lambda s: s['returnedRows'],
}

def business_days(report):
    zone = ZoneInfo('Asia/Shanghai')
    # Identify an action that crosses midnight, including one after the last observed risk-date label.
    sampled = {datetime.fromtimestamp(stamp / 1000, zone).date().isoformat()
               for sample in report['samples']
               for stamp in (sample['interactionAtUnixMs'], sample['readableAtUnixMs'])
               if stamp is not None}
    return set(report.get('businessDays', [])) | sampled

def collect(directory, partial):
    expected = defaultdict(int)
    individual = defaultdict(list)
    journeys = defaultdict(lambda: defaultdict(dict))
    actions = defaultdict(set)
    experimental = defaultdict(dict)
    for path in directory.glob('paired-browser-*.json'):
        match = re.fullmatch(r'paired-browser-(base|after)-([1-9][0-9]*)\.json', path.name)
        if match is None:
            continue
        side, block = match.groups()
        experimental[int(block)][side] = json.loads(path.read_text(encoding='utf-8'))
    paired_blocks = {block: pair for block, pair in experimental.items() if set(pair) == {'base', 'after'}}
    if not paired_blocks:
        raise SystemExit('No completed matching browser benchmark blocks')
    if not partial and (len(paired_blocks) < 5 or len(paired_blocks) != len(experimental)):
        raise SystemExit('Official report requires at least five complete base/after blocks. Use --partial for progress.')
    matched = {}
    runtimes = defaultdict(set)
    manifests = set()
    for block, pair in sorted(paired_blocks.items()):
        days = {side: business_days(report) for side, report in pair.items()}
        if len(days['base']) != 1 or days['base'] != days['after']:
            message = f'Block {block} has a business-day mismatch. {days}'
            if not partial:
                raise SystemExit(message)
            print(message)
            continue
        matched[block] = pair
        for side, report in pair.items():
            asset = report['webAsset']
            runtimes[side].add((report['runtimeCommit'], asset['entry'], asset['sha256']))
            if len(runtimes[side]) > 1:
                raise ValueError(f'Runtime changed across {side} blocks')
            settings = report['settings']
            manifest = settings.get('expectedActions')
            if not partial:
                if report['failedJourneys'] or not manifest or settings['trials'] < 2:
                    raise SystemExit(f'{side}/{block} failed or did not run the full expected action manifest')
                if ({device['name'] for device in settings['devices']} != {'desktop', 'mobile'} or
                        set(settings['passes']) != {'fresh', 'repeat'} or set(settings['journeys']) != {'risk', 'delivery', 'products'}):
                    raise SystemExit(f'{side}/{block} has incomplete benchmark coverage')
            if manifest:
                manifests.add(tuple((journey, tuple(labels)) for journey, labels in sorted(manifest.items())))
                if len(manifests) != 1:
                    raise SystemExit('The expected action manifest changed between browser reports')
                for journey, labels in manifest.items():
                    actions[journey].update(labels)
            for device in settings['devices']:
                for stage in settings['passes']:
                    for journey in settings['journeys']:
                        expected[side, device['name'], stage, journey] += settings['trials']
            for sample in report['samples']:
                if manifest and sample['action'] not in manifest.get(sample['journey'], []):
                    raise SystemExit(f'Unexpected measurement action in {side}/{block}')
                group = (side, sample['device'], sample['pass'], sample['journey'])
                individual[group + (sample['action'],)].append(sample)
                trial = (block, sample['trial'])
                store = journeys[group][trial]
                if sample['action'] in store:
                    raise ValueError(f'Duplicate {group}/{trial}/{sample["action"]}')
                store[sample['action']] = sample
                actions[sample['journey']].add(sample['action'])
    if not matched:
        raise SystemExit('No browser benchmark blocks match by business day')
    return expected, individual, journeys, actions, len(matched)

def usable(sample):
    return not sample['errors'] and all(metric(sample) is not None for metric in metrics.values())

def summarize(samples):
    stats = {}
    for name in metrics:
        values = sorted(sample[name] for sample in samples)
        stats.update({
            name + '_p50': round(statistics.median(values), 3) if values else None,
            name + '_p95': round(values[math.ceil(len(values) * 0.95) - 1], 3) if values else None,
            name + '_min': round(values[0], 3) if values else None,
            name + '_max': round(values[-1], 3) if values else None,
        })
    return stats

def flatten(sample):
    return {name: metric(sample) for name, metric in metrics.items()}

def scenario_row(group, label, kind, *, dataset, expected, attempted, samples, blocks):
    side, device, stage, journey = group
    return {
        'side': side, 'dataset': dataset, 'device': device, 'pass': stage, 'journey': journey,
        'level': kind, 'action': label, 'paired_blocks': blocks,
        'expected': expected, 'attempted': attempted, 'n': len(samples),
        'errors': attempted - len(samples), 'missing': expected - attempted,
        **summarize(samples),
    }

def total(by_action):
    return {name: sum(metric(sample) for sample in by_action.values()) for name, metric in metrics.items()}

def rows(directory, dataset, partial):
    expected, individual, journeys, actions, blocks = collect(directory, partial)
    for group, count in sorted(expected.items()):
        labels = actions[group[-1]]
        for label in sorted(labels):
            entries = individual[group + (label,)]
            samples = [flatten(entry) for entry in entries if usable(entry)]
            yield scenario_row(group, label, 'action', dataset=dataset, expected=count, attempted=len(entries), samples=samples, blocks=blocks)
        by_trial = journeys[group]
        samples = [total(trial) for trial in by_trial.values()
                   if set(trial) == labels and all(usable(entry) for entry in trial.values())]
        yield scenario_row(group, 'sum-of-measured-actions', 'journey', dataset=dataset, expected=count, attempted=len(by_trial), samples=samples, blocks=blocks)

def main():
    parser = argparse.ArgumentParser(description='Summarize matched browser benchmark blocks by action and journey.')
    parser.add_argument('directory', type=Path, help='Directory containing paired-browser-{base,after}-{block}.json')
    parser.add_argument('--dataset', default='', help='Dataset label to add to every CSV row')
    parser.add_argument('--output', type=Path, help='CSV path. Defaults to DIRECTORY/paired-browser-summary.csv')
    parser.add_argument('--partial', action='store_true', help='Report interim results before all official blocks pass')
    args = parser.parse_args()
    items = list(rows(args.directory, args.dataset, args.partial))
    if not args.partial:
        failures = [item for item in items if item['errors'] or item['missing']]
        if failures:
            first = failures[0]
            raise SystemExit(f'{len(failures)} browser report rows have errors or missing samples. First {first["side"]}/{first["device"]}/{first["pass"]}/{first["action"]}.')
    output = args.output or args.directory / 'paired-browser-summary.csv'
    with output.open('w', newline='', encoding='utf-8') as file:
        writer = csv.DictWriter(file, fieldnames=list(items[0]))
        writer.writeheader()
        writer.writerows(items)
    print(f'{len(items)} rows. {items[0]["paired_blocks"]} matched blocks.')


if __name__ == '__main__':
    main()
