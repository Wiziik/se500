# SE-500 Web Controller

Browser-based control surface for a Roland SE-500 style workflow, backed by a small Node.js relay server.

## What it includes

- `server.js`: serves the local web app and relays WebSocket messages between controller and phone clients
- `se500-midi-controller.html`: main desktop controller interface
- `se500-phone-remote.html`: simplified phone remote interface
- `ws-test.html`: WebSocket test page
- `package.json`: Node project metadata and dependencies

## How it works

The Node server listens on port `8080` by default, serves the static HTML files from the project folder, and accepts WebSocket connections from both the desktop controller and the phone remote. Messages are broadcast between connected clients so the phone can reflect controller state and trigger actions remotely.

## Requirements

- Node.js
- npm

Dependencies:

- `ws`
- `midi`

## Install

```bash
npm install
```

## Run

```bash
npm start
```

Or choose a custom port:

```bash
node server.js 8080
```

## Open in browser

After the server starts, open:

- Controller: `http://<your-local-ip>:8080/`
- Phone remote: `http://<your-local-ip>:8080/se500-phone-remote.html`

## Notes

- `server.js.bak` and `server_new.js` are included as local variants/backups from development.
- The default homepage served by the server is `se500-midi-controller.html`.
