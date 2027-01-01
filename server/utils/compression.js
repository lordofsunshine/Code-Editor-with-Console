import { promisify } from 'util';
import zlib from 'zlib';

const brotli = promisify(zlib.brotliCompress);
const unbrotli = promisify(zlib.brotliDecompress);

const IMAGE_EXTENSIONS = ['jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp', 'tiff', 'tif', 'svg', 'ico', 'avif', 'apng'];
const VIDEO_EXTENSIONS = ['mp4', 'webm', 'mov', 'avi', 'mkv', 'm4v', 'ogv'];
const AUDIO_EXTENSIONS = ['mp3', 'wav', 'ogg', 'flac', 'm4a', 'aac', 'opus'];
const TEXT_EXTENSIONS = new Set([
  'txt', 'text', 'md', 'markdown', 'rst', 'adoc', 'tex', 'bib',
  'html', 'htm', 'xhtml', 'css', 'scss', 'sass', 'less', 'styl',
  'js', 'mjs', 'cjs', 'jsx', 'ts', 'tsx', 'json', 'jsonc', 'json5', 'map',
  'xml', 'xsl', 'xslt', 'svg', 'yml', 'yaml', 'toml', 'ini', 'conf', 'cfg',
  'env', 'properties', 'csv', 'tsv', 'log', 'sql', 'graphql', 'gql',
  'sh', 'bash', 'zsh', 'fish', 'bat', 'cmd', 'ps1', 'psd1', 'psm1',
  'py', 'pyw', 'rb', 'php', 'java', 'kt', 'kts', 'gradle', 'groovy', 'scala',
  'c', 'h', 'cpp', 'cc', 'cxx', 'hpp', 'hh', 'cs', 'go', 'rs', 'swift', 'dart',
  'lua', 'pl', 'pm', 'r', 'vue', 'svelte', 'astro', 'coffee', 'pug', 'haml',
  'proto', 'thrift', 'tf', 'hcl', 'nix', 'ex', 'exs', 'erl', 'hs', 'ml', 'clj',
  'dockerfile', 'makefile', 'cmake', 'gitignore', 'gitattributes', 'editorconfig',
  'npmrc', 'lock', 'license', 'readme', 'changelog', 'authors', 'notice'
]);
const MAX_CONTENT_SIZE = 50 * 1024 * 1024;

function getFileExtension(filename) {
  if (!filename || typeof filename !== 'string') {
    return '';
  }
  const base = filename.split('/').pop().split('\\').pop();
  if (!base.includes('.')) {
    return '';
  }
  return base.split('.').pop().toLowerCase();
}

export function isImage(filename) {
  return IMAGE_EXTENSIONS.includes(getFileExtension(filename));
}

export function isVideo(filename) {
  return VIDEO_EXTENSIONS.includes(getFileExtension(filename));
}

export function isAudio(filename) {
  return AUDIO_EXTENSIONS.includes(getFileExtension(filename));
}

export function isMediaFile(filename) {
  return isImage(filename) || isVideo(filename) || isAudio(filename);
}

export function isTextFile(filename) {
  if (!filename || typeof filename !== 'string') {
    return false;
  }
  const base = filename.split('/').pop().split('\\').pop();
  if (!base) {
    return false;
  }
  if (!base.includes('.')) {
    return true;
  }
  return TEXT_EXTENSIONS.has(getFileExtension(filename));
}

export function isBinaryFile(filename) {
  return !isTextFile(filename);
}

export async function compressFile(buffer, filename) {
  if (!Buffer.isBuffer(buffer)) {
    throw new Error('Buffer required');
  }
  if (!filename || typeof filename !== 'string') {
    throw new Error('Valid filename required');
  }
  if (!isTextFile(filename)) {
    return buffer;
  }
  if (buffer.length > MAX_CONTENT_SIZE) {
    throw new Error('Content too large');
  }
  return await brotli(buffer, {
    params: {
      [zlib.constants.BROTLI_PARAM_QUALITY]: 4,
      [zlib.constants.BROTLI_PARAM_SIZE_HINT]: buffer.length
    }
  });
}

export async function decompressFile(buffer, filename) {
  if (!Buffer.isBuffer(buffer)) {
    throw new Error('Buffer required');
  }
  if (!filename || typeof filename !== 'string') {
    throw new Error('Valid filename required');
  }
  if (!isTextFile(filename)) {
    return buffer;
  }
  return await unbrotli(buffer);
}
