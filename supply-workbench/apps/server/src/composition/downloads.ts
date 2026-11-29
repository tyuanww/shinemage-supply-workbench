import { can } from '@sw/application';
import { hasActiveDeliveryNoteFile, hasVisibleProductImageFile, hasWeeklyReportFile, type AppDatabase } from '@sw/persistence';
import type { PlatformApi } from '../http/platform-api.js';

export type StoredFileReader = { read(fileId: string): Promise<Uint8Array | undefined> };

export function scopedDownloads(db: AppDatabase, files: StoredFileReader): PlatformApi['files'] {
  return {
    async read(fileId, actor) {
      if (can(actor, 'products.read') && await hasVisibleProductImageFile(db, fileId)) return files.read(fileId);
      if (can(actor, 'reports.read') && await hasWeeklyReportFile(db, fileId)) return files.read(fileId);
      if (can(actor, 'data.read') && await hasActiveDeliveryNoteFile(db, fileId)) return files.read(fileId);
      return undefined;
    },
  };
}
