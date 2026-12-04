import React, { useEffect, useRef, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { DownloadTask, ThemeMode } from '../types';
import { api } from '../services/api';
import { DownloadProgressWindow } from './DownloadProgressWindow';

export const ProgressWindowApp: React.FC = () => {
  const initialTaskId = new URLSearchParams(window.location.search).get('taskId') || '';
  const [taskId, setTaskId] = useState(initialTaskId);
  const taskIdRef = useRef(initialTaskId);
  const [task, setTask] = useState<DownloadTask | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let disposed = false;
    const unlisten: Array<() => void> = [];

    const setSelectedTask = (id: string) => {
      taskIdRef.current = id;
      setTaskId(id);
      void api.getTasks().then((items) => {
        if (!disposed) setTask(items.find((item) => item.id === id) || null);
      }).catch((error) => {
        console.error('Could not refresh the selected download:', error);
      });
    };

    const register = async () => {
      const stops = await Promise.all([
        listen<DownloadTask>('task_updated', (event) => {
          if (event.payload.id === taskIdRef.current) setTask(event.payload);
        }),
        listen<DownloadTask>('task_added', (event) => {
          if (event.payload.id === taskIdRef.current) setTask(event.payload);
        }),
        listen<DownloadTask[]>('tasks_cleared', (event) => {
          setTask(event.payload.find((item) => item.id === taskIdRef.current) || null);
        }),
        listen<{ id: string }>('task_deleted', (event) => {
          if (event.payload.id === taskIdRef.current) setTask(null);
        }),
        listen<{ taskId: string }>('download-progress-select-task', (event) => {
          if (event.payload?.taskId) setSelectedTask(event.payload.taskId);
        }),
      ]);
      if (disposed) stops.forEach((stop) => stop());
      else unlisten.push(...stops);
    };

    void register().catch((error) => console.error('Could not subscribe to download updates:', error));
    void api.getTasks().then((items) => {
      if (disposed) return;
      setTask(items.find((item) => item.id === taskIdRef.current) || null);
      setLoading(false);
    }).catch((error) => {
      console.error('Could not load download details:', error);
      if (!disposed) setLoading(false);
    });

    try {
      const savedTheme = localStorage.getItem('vanta_theme') as ThemeMode | null;
      const dark = savedTheme !== 'light' && (savedTheme !== 'system' || window.matchMedia('(prefers-color-scheme: dark)').matches);
      document.documentElement.classList.toggle('dark', dark);
    } catch {
      document.documentElement.classList.add('dark');
    }

    return () => {
      disposed = true;
      unlisten.forEach((stop) => stop());
    };
  }, []);

  const close = () => {
    void getCurrentWindow().close();
  };

  if (loading) {
    return <div className="flex h-screen items-center justify-center bg-[var(--vanta-bg)] text-xs text-[var(--vanta-muted)]">Loading download details…</div>;
  }

  if (!task) {
    return (
      <div className="flex h-screen flex-col items-center justify-center gap-3 bg-[var(--vanta-bg)] px-6 text-center text-[var(--vanta-muted)]">
        <p className="text-sm">This download is no longer available.</p>
        <button type="button" onClick={close} className="rounded-lg border border-[var(--vanta-border)] px-3 py-2 text-xs text-[var(--vanta-text)]">Close window</button>
      </div>
    );
  }

  return (
    <DownloadProgressWindow
      task={task}
      onClose={close}
      onPause={(id) => api.pauseTask(id)}
      onResume={(id) => api.resumeTask(id)}
      onCancel={(id) => api.cancelTask(id)}
      onRetry={(id) => api.retryTask(id)}
      onOpenFolder={(selected) => api.openTaskFolder(selected)}
    />
  );
};
