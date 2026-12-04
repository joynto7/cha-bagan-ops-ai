# src/ui — operator console

React 19 + Vite + Tailwind v4 + shadcn/ui (`components.json`, Nova preset, Radix base). Track T4.

```bash
npm run ui:install   # once
npm run api          # API on :3000 (needs Postgres: npm run db:up)
npm run ui:dev       # console on http://localhost:5173 (proxies /api → :3000)
```

- Types come from the backend (`src/core`, `src/contracts`) so the UI and API never drift.
- Role switcher sends `x-demo-role`; there is no real authentication (§11).
- Times are stored in UTC and shown in BST (Asia/Dhaka).
- Colours: sequential blue for measured requests, neutral grey for excluded ones; reserved status colours
  (SEV-1/2/3) always ship with an icon and a label.
