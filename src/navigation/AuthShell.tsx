import {Outlet} from 'react-router-dom';

export function AuthShell() {
  return (
    <div className="auth-shell">
      <div className="auth-titlebar" data-tauri-drag-region />
      <Outlet />
    </div>
  );
}
