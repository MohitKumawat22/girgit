# ColorSense

**ColorSense** is a laptop-first, Apple-inspired white-studio object color reader built with a **Next.js 15 + TypeScript** frontend and a **FastAPI + YOLOv8n-seg + OpenCV/KMeans** Python backend.

---

## Project Structure

```text
colorscreen/
├── package.json            # Next.js 15 + React 19 + TypeScript config
├── next.config.mjs         # Production Next.js configuration & /api/health rewrite
├── tsconfig.json
├── src/
│   ├── app/
│   │   ├── layout.tsx      # Root App Router layout & metadata
│   │   ├── page.tsx        # Entry page
│   │   └── globals.css     # Apple-inspired white studio theme & animations
│   ├── components/
│   │   └── ColorSenseApp.tsx
│   └── lib/
│       └── color.ts        # RGB, HSL, OKLCH, WCAG luminance helpers
├── backend/
│   ├── main.py             # FastAPI + /ws WebSocket + /health + CORS
│   └── vision.py           # YOLOv8n-seg, same-color detector, LAB KMeans
├── run.py                  # Starts Python backend on port 8000
├── requirements.txt
├── Dockerfile.web          # Production Next.js container
├── Dockerfile.backend      # Production Python/YOLOv8 container
└── docker-compose.yml      # Full-stack production orchestration
```

---

## Local Setup & Production Build

### 1. Python Vision Backend (Port 8000)

```powershell
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements.txt
python run.py --no-browser
```
*(Pass `--gpu` to use CUDA/MPS instead of CPU.)*

### 2. Next.js Production Build & Start (Port 3000)

```bash
npm install
npm run build
npm run start
```
Open **http://localhost:3000**. On `localhost`, Next.js automatically connects to `ws://localhost:8000/ws`.

---

## Production Deployment

### Option A: Docker Compose
```bash
docker compose up --build -d
```
- Next.js production server: `http://localhost:3000`
- FastAPI vision backend: `http://localhost:8000`

### Option B: Split Cloud Deployment (e.g. Vercel + Render/Fly/Cloud VM)
1. Deploy the Python backend (`Dockerfile.backend`) with HTTPS/WSS enabled and set `ALLOWED_ORIGINS=https://your-frontend.example.com`.
2. Deploy the Next.js frontend with:
   - `NEXT_PUBLIC_WS_URL=wss://your-backend.example.com/ws`
   - `BACKEND_HTTP_URL=https://your-backend.example.com`

---

## Usage Tips & Shortcuts

- **Set laptop brightness to 80–100%**: The screen defaults to pure `#FFFFFF` white studio lighting so objects held **10–25 cm** from the webcam are lit evenly.
- **Shortcuts**:
  - `space` — Return to pure white light / scan next object
  - `C` / `Ctrl+C` — Copy active color (`V` cycles `hex` → `rgb` → `oklch`)
  - `D` — Open **Your colors** (last 10 captures)
  - `?` — Open **How it works & Calibration** (**Calibrate with white paper**)
  - `esc` — Quit / stop camera & exit fullscreen
