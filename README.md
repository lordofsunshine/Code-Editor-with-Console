# Code Editor

[Русская версия](README_RU.md)

![Code Editor](docs/screenshots/banner.png)

Web-based code editor built on Monaco, Fastify, Socket.IO and SQLite. Users create projects, edit files in the browser, share projects with other users and chat inside a project.

Live demo: https://code.lordofsunshine.wiki

## Screenshots

![Editor](docs/screenshots/editor.png)

![Editor with live preview](docs/screenshots/editor-preview.png)

![Project chat](docs/screenshots/chat.png)

![Sign in](docs/screenshots/auth.png)

![Landing page](docs/screenshots/landing.png)

## Features

- Monaco editor with tabs, per-file models and per-file autosave (1 second delay).
- File tree with folders, file creation, upload and project download.
- Sharing: invitations with editor and viewer roles, collaborator removal.
- Collaborative editing: changes are sent as text deltas over Socket.IO and applied to Monaco models.
- Preview for HTML (with local CSS and JS inlined), CSS, JavaScript, Markdown, SVG, images, audio and video.
- Project chat with message history and server-side rate limit.
- Binary files are stored as base64 data URLs and shown in a media viewer.
- User profiles with avatar upload.
- Server-side limits: 6 projects per user, 32 files per project, 50 MB per file, 5 MB per avatar.
- Cleanup task for inactive users and projects (90 days by default).

## Requirements

- Node.js 18 or newer (tested on Node 26).
- Build tools for native modules `bcrypt` and `better-sqlite3` if prebuilt binaries are unavailable.

## Installation

```bash
npm install
npm run start
```

Development mode with automatic restarts:

```bash
npm run dev
```

The server listens on `http://localhost:3000`. Routes:

- `/` — landing page
- `/auth` — registration and login
- `/editor` — editor, requires an active session

## Configuration

Environment variables:

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `3000` | HTTP port |
| `NODE_ENV` | unset | `production` enables request logging and secure cookies |
| `SESSION_SECRET` | generated | Secret used to sign session cookies. Without it, the server generates a secret and stores it in `data/.session-secret` |
| `COOKIE_SECURE` | `false` | Set to `true` to send the session cookie only over HTTPS |
| `TRUST_PROXY` | `false` | Set to `true` when running behind a reverse proxy |

`config.json` in the project root overrides the defaults in `server/config.js`:

- `limits.maxProjects`, `limits.maxFilesPerProject`, `limits.maxFileSize`, `limits.maxAvatarSize`
- `features.enablePreview`, `features.autoSave`, `features.autoSaveDelay`
- `cleanup.inactiveDays`, `cleanup.warningDays`, `cleanup.enableAutoCleanup`

## Storage

- `data/editor.db` — SQLite database: users, projects, file metadata, collaborators, invitations, chat messages and server sessions.
- `storage/projects/<projectId>/` — encrypted and compressed file contents.
- File contents are encrypted with AES-256-GCM. New projects use HKDF key derivation from the project key; files created before this change fall back to PBKDF2.

## Architecture

- **Frontend** (`public/`) — Monaco editor and plain ES modules. The preview renders into a sandboxed iframe through Blob URLs.
- **Backend** (`server/`) — Fastify routes under `/api/auth`, `/api/projects`, `/api/files`, `/api/invitations`, `/api/warnings`, `/api/settings`, `/api/search`, `/api/chat`.
- **Realtime** (`server/socket.js`) — Socket.IO. Each project is a room. Socket connections are authenticated with the signed `sessionId` cookie; client-supplied user data is ignored. Viewers cannot send edit, create or delete events.
- **Sessions** — stored in the `sessions` table, so login survives server restarts. Logout removes the session record.
- **CSRF** — all state-changing `/api/*` requests require the `X-CSRF-Token` header matching the session token.
- **Search** — file list and content search have limits on file size, number of files and number of results.

## Vercel Deployment

The `api/` folder contains a serverless entry point. On Vercel the app uses `/tmp`, which is ephemeral, and server-side WebSocket connections and cron cleanup are not available. Collaboration, chat and automatic cleanup will not work in that environment.

## Known Limitations

- Old binary files compressed with the previous Brotli layout cannot be read by the current decompression code.
- There is no conflict resolution for simultaneous edits to the same region; clients apply received deltas in arrival order.

## License

See `LICENSE`.
