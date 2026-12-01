import { sql, type SQLWrapper } from 'drizzle-orm';

export function needsNormalization(column: SQLWrapper) {
  // 可打印 ASCII 中除空格外的字符不受 NFKC 和空白整理影响。其余候选交给领域规则。
  return sql`${column} collate "C" ~ '[^!-~]'`;
}
