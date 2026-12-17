import { DatabaseSync } from 'node:sqlite';

function normalize(value) {
  if (value === undefined) return null;
  if (Array.isArray(value)) return Uint8Array.from(value);
  return value;
}
function plain(value) {
  if (typeof value === 'bigint') return Number(value);
  if (value instanceof Uint8Array) return [...value];
  return value;
}
function clean(row) {
  return row && Object.fromEntries(Object.entries(row).map(([key, value]) => [key, plain(value)]));
}
class Prepared {
  constructor(owner, sql, params = []) { this.owner = owner; this.sql = sql; this.params = params; }
  bind(...params) { return new Prepared(this.owner, this.sql, params.map(normalize)); }
  execute() {
    const statement = this.owner.db.prepare(this.sql);
    const start = performance.now();
    let results = [], changes = 0, lastRowId = 0;
    if (statement.columns().length > 0) results = statement.all(...this.params).map(clean);
    else { const result = statement.run(...this.params); changes = Number(result.changes); lastRowId = Number(result.lastInsertRowid); }
    return { success: true, results, meta: { duration: performance.now()-start, changes, last_row_id: lastRowId, changed_db: changes > 0 } };
  }
  async run() { return this.execute(); }
  async all() { return this.execute(); }
  async first(column) { const row = this.execute().results[0] ?? null; return column === undefined ? row : row?.[column] ?? null; }
  async raw(options = {}) {
    const statement = this.owner.db.prepare(this.sql); const columns = statement.columns().map(c => c.name);
    const rows = statement.all(...this.params).map(row => columns.map(key => plain(row[key])));
    return options.columnNames ? [columns, ...rows] : rows;
  }
}
export class D1 {
  constructor(path) { this.db = new DatabaseSync(path); this.db.exec('PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;'); }
  prepare(sql) { return new Prepared(this, sql); }
  async batch(statements) {
    this.db.exec('BEGIN IMMEDIATE');
    try { const results = statements.map(stmt => { if (!(stmt instanceof Prepared) || stmt.owner !== this) throw new Error('Invalid D1 batch statement'); return stmt.execute(); }); this.db.exec('COMMIT'); return results; }
    catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }
  close() { this.db.close(); }
}
