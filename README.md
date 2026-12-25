# Tadrees Camp — Human Bingo

One small Node server (no framework, one dependency for the QR code).

| Page | Who | What |
|---|---|---|
| `/` | Players | Join by name, tap a box, type the person's name |
| `/screen` | Projector | QR + link in the lobby, timer and race during play, winners and statistics at the end |
| `/host` | You | PIN-protected: questions, grid size, winners, timer, start / end / new round |

## Run locally
    npm install
    npm start          # http://localhost:3000

## Deploy on Render
Web service, Node runtime, build `npm install`, start `npm start` (or use `render.yaml`).
Set `HOST_PIN` to your own host code (default `2026`).

## Notes
- State is kept in memory. The host page keeps a copy of the questions and settings in its
  browser and restores them if the server restarts empty.
- On Render's free plan the service sleeps after ~15 idle minutes; open the site a few
  minutes before the session so it is awake.
