# TECHQUEST 2027 — Round 2: The Grand Coding Finale
**Hosted by Web2Hub Technologies**

A full-stack competitive coding and debugging platform featuring a light championship UI, permanent language-locked tracks (**C, Java, Python**), a 3-stage IDE arena (**Bug Hunt → Logic Breaker → Code Master**), isolated sandboxed code execution (Judge0 or container/local runtime sandboxes), proctoring & plagiarism monitoring, and official verified standings with printable certificates.

## Quick Start (Local)

```powershell
npm start
```

- **Participant Website:** `http://localhost:3000`
- **Organizer Admin Console:** `http://localhost:3000/admin`

## Default Organizer & Seeded Finalist Accounts

- **Admin Console:** username `admin`, password `Web2Hub@2027` (set `ADMIN_PASSWORD` in production)
- **Seeded Finalist Access Codes:** `TQ27-001`, `TQ27-002`, `TQ27-003`, `TQ27-004`, `TQ27-005` (manage or bulk-import via CSV in `/admin`)

## 24/7 Cloud Hosting

### Option A: Render (One-Click Blueprint with `render.yaml`)
1. Push this folder to a private GitHub repository.
2. In Render, click **New → Blueprint** and select your repository.
3. Render automatically reads [render.yaml](file:///d:/Round%202/render.yaml) and builds [Dockerfile](file:///d:/Round%202/Dockerfile) with **Node 24, Python 3, GCC (C), and OpenJDK (Java)** plus a persistent disk at `/app/data`.
4. Enter `ADMIN_PASSWORD` (and optional `JUDGE0_URL` / `JUDGE0_API_KEY`) when prompted.

### Option B: Railway
1. Push to GitHub and create a new **Railway Project → Deploy from GitHub Repo** (Railway automatically detects [Dockerfile](file:///d:/Round%202/Dockerfile)).
2. Attach a **Volume** mounted at `/app/data`.
3. Set environment variables: `DB_PATH=/app/data/techquest.db`, `ADMIN_PASSWORD`, `SESSION_SECRET`, and optional `JUDGE0_URL` / `JUDGE0_API_KEY`.
4. Generate a public domain under **Settings → Networking**.

### Option C: Docker on a Cloud VPS (AWS EC2 / DigitalOcean / Azure)
```bash
docker build -t techquest-round2 .
docker run -d --restart unless-stopped \
  -p 3000:3000 \
  -v techquest_data:/app/data \
  -e ADMIN_PASSWORD="YourStrongPassword" \
  -e SESSION_SECRET="YourRandomSecret" \
  --name techquest-round2 techquest-round2
```

## Verification

```powershell
npm test
```
