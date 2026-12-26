import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

function clean(value, max) {
  return String(value ?? '').replace(/\r\n/g, '\n').trim().slice(0, max);
}

function nowIso() {
  return new Date().toISOString();
}

/** 两张很简单的表：快递 parcels + 会话的最后一条快递会话 sessions。 */
export class ParcelStore {
  constructor(dbPath = ':memory:') {
    if (dbPath !== ':memory:') fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    this.db = new DatabaseSync(dbPath);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS parcels (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        courier TEXT NOT NULL,
        pickup_code TEXT NOT NULL,
        station TEXT NOT NULL,
        item TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'pending',
        created_at TEXT NOT NULL,
        picked_at TEXT
      );
      CREATE TABLE IF NOT EXISTS sessions (
        id TEXT PRIMARY KEY,
        last_parcel_id INTEGER,
        updated_at TEXT NOT NULL
      );
    `);
  }

  close() {
    this.db.close();
  }

  addParcel({ courier, pickup_code, station, item = '' } = {}) {
    const cleanCourier = clean(courier, 20);
    const cleanCode = clean(pickup_code, 30);
    const cleanStation = clean(station, 40);
    if (!cleanCode) throw new Error('取件码不能为空');
    if (!cleanCourier) throw new Error('快递公司不能为空');
    if (!cleanStation) throw new Error('取件地点不能为空');
    const result = this.db.prepare(`
      INSERT INTO parcels (courier, pickup_code, station, item, status, created_at)
      VALUES (?, ?, ?, ?, 'pending', ?)
    `).run(cleanCourier, cleanCode, cleanStation, clean(item, 60), nowIso());
    return this.getParcel(Number(result.lastInsertRowid));
  }

  getParcel(id) {
    const numericId = Number(id);
    if (!Number.isInteger(numericId) || numericId <= 0) return null;
    return this.db.prepare('SELECT * FROM parcels WHERE id = ?').get(numericId) || null;
  }

  listParcels({ status = 'pending' } = {}) {
    let rows;
    if (status === 'all') {
      rows = this.db.prepare("SELECT * FROM parcels ORDER BY CASE status WHEN 'pending' THEN 0 ELSE 1 END, id DESC").all();
    } else if (status === 'picked') {
      rows = this.db.prepare("SELECT * FROM parcels WHERE status = 'picked' ORDER BY picked_at DESC, id DESC").all();
    } else {
      rows = this.db.prepare("SELECT * FROM parcels WHERE status = 'pending' ORDER BY id ASC").all();
    }
    return rows;
  }

  markPicked(id) {
    const parcel = this.getParcel(id);
    if (!parcel) throw new Error(`快递 #${id} 不存在`);
    if (parcel.status === 'picked') return parcel;
    this.db.prepare("UPDATE parcels SET status = 'picked', picked_at = ? WHERE id = ?").run(nowIso(), parcel.id);
    return this.getParcel(parcel.id);
  }

  deleteParcel(id) {
    const parcel = this.getParcel(id);
    if (!parcel) throw new Error(`快递 #${id} 不存在`);
    this.db.prepare('DELETE FROM parcels WHERE id = ?').run(parcel.id);
    return parcel;
  }

  setLastParcel(sessionId, parcelId) {
    const id = String(sessionId || 'default').slice(0, 80);
    this.db.prepare(`
      INSERT INTO sessions (id, last_parcel_id, updated_at) VALUES (?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET last_parcel_id = excluded.last_parcel_id, updated_at = excluded.updated_at
    `).run(id, parcelId, nowIso());
  }

  getLastParcelId(sessionId) {
    const row = this.db.prepare('SELECT last_parcel_id FROM sessions WHERE id = ?').get(String(sessionId || 'default').slice(0, 80));
    return row?.last_parcel_id ? Number(row.last_parcel_id) : null;
  }
}
