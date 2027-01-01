import fs from 'fs/promises';
import path from 'path';
import { existsSync } from 'fs';
import { tmpdir } from 'os';
import { encryptData, decryptData, hashProjectId, hashFileName } from './encryption.js';
import { compressFile, decompressFile, isTextFile } from './compression.js';

const STORAGE_ROOT = process.env.VERCEL
  ? path.join(tmpdir(), 'code-editor-storage')
  : path.join(process.cwd(), 'storage');
const PROJECTS_DIR = path.join(STORAGE_ROOT, 'projects');
const MAX_CONTENT_SIZE = 50 * 1024 * 1024;
const MAX_STORED_FILE_SIZE = 100 * 1024 * 1024;
const MIME_TYPES = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  gif: 'image/gif',
  webp: 'image/webp',
  svg: 'image/svg+xml',
  mp4: 'video/mp4',
  webm: 'video/webm',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  ogg: 'audio/ogg',
  opus: 'audio/ogg',
  ico: 'image/x-icon',
  bmp: 'image/bmp',
  avif: 'image/avif',
  apng: 'image/apng',
  tiff: 'image/tiff',
  tif: 'image/tiff',
  mov: 'video/quicktime',
  avi: 'video/x-msvideo',
  mkv: 'video/x-matroska',
  flac: 'audio/flac',
  m4a: 'audio/mp4',
  pdf: 'application/pdf',
  zip: 'application/zip',
  gz: 'application/gzip',
  tar: 'application/x-tar',
  rar: 'application/vnd.rar',
  '7z': 'application/x-7z-compressed',
  woff: 'font/woff',
  woff2: 'font/woff2',
  ttf: 'font/ttf',
  otf: 'font/otf',
  eot: 'application/vnd.ms-fontobject',
  wasm: 'application/wasm',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ppt: 'application/vnd.ms-powerpoint',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation'
};

async function ensureStorageExists() {
  if (!existsSync(STORAGE_ROOT)) {
    await fs.mkdir(STORAGE_ROOT, { recursive: true, mode: 0o700 });
  }
  if (!existsSync(PROJECTS_DIR)) {
    await fs.mkdir(PROJECTS_DIR, { recursive: true, mode: 0o700 });
  }
}

function validatePath(filePath) {
  if (!filePath || typeof filePath !== 'string') {
    throw new Error('Invalid path');
  }
  const normalized = path.normalize(filePath);
  if (normalized.includes('..') || path.isAbsolute(normalized) || normalized.includes('\0')) {
    throw new Error('Invalid path');
  }
  const suspicious = ['../', '..\\', './', '.\\'];
  if (suspicious.some(s => filePath.includes(s))) {
    throw new Error('Invalid path');
  }
  return normalized;
}

function isPathInside(parent, child) {
  const relativePath = path.relative(path.resolve(parent), path.resolve(child));
  return relativePath && !relativePath.startsWith('..') && !path.isAbsolute(relativePath);
}

export async function initStorage() {
  await ensureStorageExists();
}

function getProjectDir(projectId) {
  if (!Number.isInteger(projectId) || projectId <= 0) {
    throw new Error('Invalid project ID');
  }
  const hashedId = hashProjectId(projectId);
  return path.join(PROJECTS_DIR, hashedId);
}

function getFilePath(projectId, fileId, projectKey) {
  if (!Number.isInteger(projectId) || projectId <= 0 || !Number.isInteger(fileId) || fileId <= 0) {
    throw new Error('Invalid IDs');
  }
  if (!projectKey || typeof projectKey !== 'string') {
    throw new Error('Invalid project key');
  }
  const projectDir = getProjectDir(projectId);
  const hashedFileName = hashFileName(String(fileId), projectKey);
  return path.join(projectDir, hashedFileName);
}

export async function createProjectStorage(projectId) {
  if (!Number.isInteger(projectId) || projectId <= 0) {
    throw new Error('Invalid project ID');
  }
  const projectDir = getProjectDir(projectId);
  
  if (existsSync(projectDir)) {
    return;
  }
  
  await fs.mkdir(projectDir, { recursive: true, mode: 0o700 });
}

export async function saveFile(projectId, fileId, fileName, content, projectKey) {
  if (!Number.isInteger(projectId) || projectId <= 0 || !Number.isInteger(fileId) || fileId <= 0) {
    throw new Error('Invalid IDs');
  }
  if (!fileName || typeof fileName !== 'string' || fileName.length > 255) {
    throw new Error('Invalid file name');
  }
  if (!projectKey || typeof projectKey !== 'string') {
    throw new Error('Invalid project key');
  }
  
  validatePath(fileName);
  
  const projectDir = getProjectDir(projectId);
  
  if (!existsSync(projectDir)) {
    await createProjectStorage(projectId);
  }
  
  let buffer;
  if (typeof content === 'string') {
    if (content.length > MAX_CONTENT_SIZE) {
      throw new Error('Content too large');
    }
    if (!isTextFile(fileName) && content.startsWith('data:')) {
      const commaIndex = content.indexOf(',');
      if (commaIndex === -1) {
        throw new Error('Invalid data URL');
      }
      const header = content.slice(5, commaIndex);
      const payload = content.slice(commaIndex + 1);
      if (header.endsWith(';base64')) {
        if (!/^[A-Za-z0-9+/]*={0,2}$/.test(payload)) {
          throw new Error('Invalid base64 data');
        }
        buffer = Buffer.from(payload, 'base64');
      } else {
        buffer = Buffer.from(decodeURIComponent(payload), 'latin1');
      }
    } else {
      buffer = Buffer.from(content, 'utf8');
    }
  } else if (Buffer.isBuffer(content)) {
    buffer = content;
  } else {
    throw new Error('Invalid content type');
  }

  if (buffer.length > MAX_CONTENT_SIZE) {
    throw new Error('Content too large');
  }
  
  const compressed = await compressFile(buffer, fileName);
  
  const encrypted = encryptData(compressed, projectKey);
  
  const filePath = getFilePath(projectId, fileId, projectKey);
  await fs.writeFile(filePath, encrypted, { mode: 0o600 });
}

export async function readFile(projectId, fileId, fileName, projectKey, asDataUrl = false) {
  if (!Number.isInteger(projectId) || projectId <= 0 || !Number.isInteger(fileId) || fileId <= 0) {
    throw new Error('Invalid IDs');
  }
  if (!fileName || typeof fileName !== 'string' || fileName.length > 255) {
    throw new Error('Invalid file name');
  }
  if (!projectKey || typeof projectKey !== 'string') {
    throw new Error('Invalid project key');
  }

  const filePath = getFilePath(projectId, fileId, projectKey);
  
  if (!existsSync(filePath)) {
    throw new Error('File not found');
  }

  const stats = await fs.stat(filePath);
  if (stats.size > MAX_STORED_FILE_SIZE) {
    throw new Error('File too large');
  }
  
  const encrypted = await fs.readFile(filePath);
  const decrypted = decryptData(encrypted, projectKey);
  const decompressed = await decompressFile(decrypted, fileName);
  
  if (asDataUrl) {
    const ext = fileName.split('.').pop().toLowerCase();
    const mimeType = MIME_TYPES[ext] || 'application/octet-stream';
    const base64 = decompressed.toString('base64');
    return `data:${mimeType};base64,${base64}`;
  }

  if (!isTextFile(fileName)) {
    return decompressed;
  }

  return decompressed.toString('utf8');
}

export async function deleteFile(projectId, fileId, projectKey) {
  if (!Number.isInteger(projectId) || projectId <= 0 || !Number.isInteger(fileId) || fileId <= 0) {
    throw new Error('Invalid IDs');
  }
  if (!projectKey || typeof projectKey !== 'string') {
    throw new Error('Invalid project key');
  }

  const filePath = getFilePath(projectId, fileId, projectKey);
  
  if (existsSync(filePath)) {
    await fs.unlink(filePath);
  }
}

export async function deleteProject(projectId) {
  if (!Number.isInteger(projectId) || projectId <= 0) {
    throw new Error('Invalid project ID');
  }

  const projectDir = getProjectDir(projectId);
  
  if (!existsSync(projectDir)) {
    return;
  }

  if (!isPathInside(PROJECTS_DIR, projectDir)) {
    throw new Error('Invalid project directory');
  }
  
  await fs.rm(projectDir, { recursive: true, force: true });
}


