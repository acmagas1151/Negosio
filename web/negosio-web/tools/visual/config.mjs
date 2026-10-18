// Isolated ports so this tooling can never collide with — or replace — a running dev API (5170) or dev server (5173).
export const API_PORT = Number(process.env.VISUAL_API_PORT ?? 5571)
export const WEB_PORT = Number(process.env.VISUAL_WEB_PORT ?? 5573)
export const CDP_PORT = Number(process.env.VISUAL_CDP_PORT ?? 9335)
export const API = `http://localhost:${API_PORT}`
export const WEB = `http://localhost:${WEB_PORT}`
export const CHROME = process.env.CHROME ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe'
