// GoTo (LogMeIn) Rescue Calling Card: the branded support app installed on the PC
// (here "AugVue"). Aura starts it with the engineer's PIN so the user doesn't have
// to type it again: CallingCard.exe -pin_code <nnnnnn>.
// Works when the Aura API runs on the user's own device (the local / lab setup).
//
// Where it is: RESCUE_CALLING_CARD_PATH in .env if set, otherwise Aura looks in the
// usual install folders for CallingCard.exe.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';

const ROOTS = [process.env['ProgramFiles(x86)'], process.env.ProgramFiles, process.env.LOCALAPPDATA, process.env.APPDATA].filter(Boolean);
const LIKELY = /calling ?card|rescue|logmein|goto|augvue/i;

let cached; // { path, at }

function find(dir, depth) {
  let list;
  try { list = fs.readdirSync(dir, { withFileTypes: true }); } catch { return null; }
  const hit = list.find((e) => e.isFile() && /^callingcard\.exe$/i.test(e.name));
  if (hit) return path.join(dir, hit.name);
  if (depth <= 0) return null;
  for (const e of list) {
    if (!e.isDirectory()) continue;
    const r = find(path.join(dir, e.name), depth - 1);
    if (r) return r;
  }
  return null;
}

export function locate({ refresh = false } = {}) {
  if (process.platform !== 'win32') return null;
  if (!refresh && cached && Date.now() - cached.at < 5 * 60_000) return cached.path;
  let found = null;
  const fromEnv = process.env.RESCUE_CALLING_CARD_PATH;
  if (fromEnv && fs.existsSync(fromEnv)) found = fromEnv;
  for (const root of ROOTS) {
    if (found) break;
    let top;
    try { top = fs.readdirSync(root, { withFileTypes: true }); } catch { continue; }
    for (const e of top) {
      if (e.isDirectory() && LIKELY.test(e.name)) {
        found = find(path.join(root, e.name), 3);
        if (found) break;
      }
    }
  }
  cached = { path: found, at: Date.now() };
  return found;
}

// What the Calling Card's exit codes mean (returned as unsigned 32-bit numbers on Windows).
const ERRORS = {
  '-5': 'The support app was not allowed to start.',
  '-7': "The support app couldn't verify the connection (certificate error).",
  '-8': "The support app can't reach GoTo Rescue. Check your internet connection.",
  '-9': "That PIN isn't valid. Check the 6 digits with your engineer.",
  '-10': 'That PIN has already been used. Ask your engineer for a new one.',
  '-11': 'The engineer closed that session. Ask them for a new PIN.',
  '-12': 'The support app hit an unknown error. Try again.',
  '-13': 'The PIN must be 6 digits.',
};
const signed = (c) => (c > 0x7fffffff ? c - 0x100000000 : c);

// Starts the Calling Card with the PIN. With -exit_on_error a wrong or used PIN closes the
// app straight away, so Aura waits a few seconds to report that; otherwise the app is
// connecting and stays open for the session.
export function launchWithPin(pin, { waitMs = 8000 } = {}) {
  const exe = locate();
  if (!exe) throw Object.assign(new Error('The support app (Calling Card) is not installed on this computer.'), { status: 404, code: 'not_installed' });
  return new Promise((resolve, reject) => {
    let done = false;
    const finish = (fn, v) => { if (!done) { done = true; fn(v); } };
    const child = spawn(exe, ['-pin_code', pin, '-accept_eula', '-exit_on_error'], { detached: true, stdio: 'ignore', windowsHide: false });
    child.on('error', (err) => finish(reject, Object.assign(new Error(`Couldn't start the support app: ${err.message}`), { status: 500 })));
    child.on('exit', (code) => {
      const c = signed(code ?? 0);
      if (c === 0) return finish(resolve, { launched: true, app: path.basename(path.dirname(exe)) });
      finish(reject, Object.assign(new Error(ERRORS[String(c)] || `The support app stopped (code ${c}).`), { status: 400, code: `cc_${c}` }));
    });
    setTimeout(() => {
      child.unref();
      finish(resolve, { launched: true, app: path.basename(path.dirname(exe)) });
    }, waitMs);
  });
}
