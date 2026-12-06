// 曲库存取：单文件 JSON + 原子写，够几千首用；规模再大换 sqlite
import fs from 'node:fs';
import path from 'node:path';

export function loadLibrary(file) {
  if (!fs.existsSync(file)) {
    return { version: 1, updated_at: null, tracks: [], sync_log: [] };
  }
  try {
    const lib = JSON.parse(fs.readFileSync(file, 'utf8'));
    lib.tracks ||= [];
    lib.sync_log ||= [];
    return lib;
  } catch {
    // 坏文件不覆盖，留个备份再从空库起
    fs.copyFileSync(file, `${file}.broken-${Date.now()}`);
    return { version: 1, updated_at: null, tracks: [], sync_log: [] };
  }
}

export function saveLibrary(file, lib) {
  lib.updated_at = new Date().toISOString();
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(lib, null, 2), 'utf8');
  fs.renameSync(tmp, file);   // 原子替换，服务器读的时候不会读到半个文件
}

/** 轨道唯一键：platform:track_id（跨平台同一个 track_id 不会撞） */
export function trackKey(platform, trackId) {
  return `${platform}:${String(trackId).replace(/^[a-z]+track_/, '')}`;
}

export function findTrack(lib, key) {
  return lib.tracks.find((t) => t.key === key);
}

export function upsertTrack(lib, track) {
  const idx = lib.tracks.findIndex((t) => t.key === track.key);
  if (idx >= 0) {
    lib.tracks[idx] = { ...lib.tracks[idx], ...track, added_at: lib.tracks[idx].added_at || track.added_at };
    return lib.tracks[idx];
  }
  lib.tracks.push(track);
  return track;
}

export function removeTrack(lib, key) {
  const i = lib.tracks.findIndex((t) => t.key === key);
  if (i >= 0) return lib.tracks.splice(i, 1)[0];
  return null;
}

/** 把任意标题变成本地安全文件名（Windows 非法字符 + 长度截断） */
export function safeName(name, maxLen = 90) {
  return String(name || 'untitled')
    .replace(/[\\/:*?"<>|\r\n\t]/g, '_')
    .replace(/\s+/g, ' ')
    .replace(/^\.+/, '')
    .trim()
    .slice(0, maxLen) || 'untitled';
}

export function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function rel(p, base) {
  return path.relative(base, p).split(path.sep).join('/');
}
