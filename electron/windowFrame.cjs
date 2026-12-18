/**
 * Lets Windows treat the frameless, transparent main window like a normal one.
 *
 * Electron leaves WS_THICKFRAME off transparent windows. Without it Windows
 * won't snap the window (drag to the top or sides, Snap Layouts), and its own
 * maximize misbehaves (the window just gets stretched to the screen). Adding
 * the style back draws no frame, since Electron already hides the non-client
 * area of frameless windows.
 */
const WS_THICKFRAME = 0x00040000;
const GWL_STYLE = -16;
const SWP_FLAGS = 0x0001 | 0x0002 | 0x0004 | 0x0020; // NOSIZE | NOMOVE | NOZORDER | FRAMECHANGED

let user32 = null;
function api() {
  if (user32) return user32;
  const koffi = require('koffi');
  koffi.struct('POINT', { x: 'int', y: 'int' });
  const lib = koffi.load('user32.dll');
  user32 = {
    get: lib.func('intptr_t __stdcall GetWindowLongPtrW(intptr_t hwnd, int index)'),
    set: lib.func('intptr_t __stdcall SetWindowLongPtrW(intptr_t hwnd, int index, intptr_t value)'),
    pos: lib.func('bool __stdcall SetWindowPos(intptr_t hwnd, intptr_t after, int x, int y, int cx, int cy, uint32 flags)'),
    releaseCapture: lib.func('bool __stdcall ReleaseCapture()'),
    post: lib.func('bool __stdcall PostMessageW(intptr_t hwnd, uint32 msg, uintptr_t wParam, intptr_t lParam)'),
    cursor: lib.func('bool __stdcall GetCursorPos(_Out_ POINT *p)'),
    show: lib.func('bool __stdcall ShowWindow(intptr_t hwnd, int cmd)'),
    zoomed: lib.func('bool __stdcall IsZoomed(intptr_t hwnd)'),
  };
  return user32;
}

function hwndOf(win) {
  const h = win.getNativeWindowHandle();
  return h.length >= 8 ? h.readBigInt64LE(0) : BigInt(h.readInt32LE(0));
}

/** True when the window now has the resizable frame Windows needs for snapping. */
function enableNativeFrame(win) {
  if (process.platform !== 'win32' || !win || win.isDestroyed()) return false;
  try {
    const { get, set, pos } = api();
    const hwnd = hwndOf(win);
    const style = BigInt(get(hwnd, GWL_STYLE));
    if ((style & BigInt(WS_THICKFRAME)) === 0n) {
      set(hwnd, GWL_STYLE, style | BigInt(WS_THICKFRAME));
      pos(hwnd, 0, 0, 0, 0, 0, SWP_FLAGS);
    }
    return (BigInt(get(hwnd, GWL_STYLE)) & BigInt(WS_THICKFRAME)) !== 0n;
  } catch (err) {
    console.warn('[window] could not enable snapping:', err.message);
    return false;
  }
}

/**
 * Start Windows' own window move from the current press, as if the title bar
 * had been grabbed. Must be called while the left button is down.
 */
function startNativeDrag(win) {
  if (process.platform !== 'win32' || !win || win.isDestroyed()) return false;
  try {
    const { releaseCapture, post, cursor } = api();
    const p = {};
    cursor(p);
    // SC_MOVE | HTCAPTION: the system "move by mouse" command, the same loop
    // a real title bar starts (with snapping).
    const WM_SYSCOMMAND = 0x0112;
    const SC_DRAGMOVE = 0xf012;
    const lParam = ((p.y & 0xffff) << 16) | (p.x & 0xffff);
    releaseCapture();
    return post(hwndOf(win), WM_SYSCOMMAND, SC_DRAGMOVE, lParam);
  } catch (err) {
    console.warn('[window] native drag failed:', err.message);
    return false;
  }
}

/**
 * Maximize / restore through Windows itself. Electron's own calls only fake it
 * on transparent windows (they set the size), so Windows wouldn't know the
 * window is maximized: no drag-down-to-restore, no snap state.
 */
function setNativeMaximized(win, maximized) {
  try {
    api().show(hwndOf(win), maximized ? 3 : 9); // SW_MAXIMIZE : SW_RESTORE
    return true;
  } catch {
    return false;
  }
}

function isNativeMaximized(win) {
  try {
    return Boolean(api().zoomed(hwndOf(win)));
  } catch {
    return false;
  }
}

module.exports = { enableNativeFrame, startNativeDrag, setNativeMaximized, isNativeMaximized };
