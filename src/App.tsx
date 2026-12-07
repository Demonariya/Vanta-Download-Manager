/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { Suspense, lazy, useState, useEffect, useRef, useCallback } from 'react';
import { emit, listen } from '@tauri-apps/api/event';
import { WebviewWindow } from '@tauri-apps/api/webviewWindow';
import { getCurrentWindow } from '@tauri-apps/api/window';
import {
  DownloadQueue,
  DownloadTask,
  EngineInfo,
  EngineStatusMap,
  AppSettings,
  NotificationItem,
  EngineInstallProgress,
  ThemeMode,
} from './types';
import { api } from './services/api';
import { isActiveTaskStatus } from './utils/download-core';
import { Sidebar, type ActiveTab } from './components/Sidebar';
import { TopBar } from './components/TopBar';
import { DownloadCenterView, type QueueScopeFilter } from './components/DownloadCenterView';

import { ClipboardMonitorBanner } from './components/ClipboardMonitorBanner';





import { TitleBar } from './components/TitleBar';
import { SafeCloseDialog } from './components/SafeCloseDialog';
import { AppMenuBar } from './components/AppMenuBar';
import { ActionToolbar } from './components/ActionToolbar';
import { StatusBar } from './components/StatusBar';

const DownloadDetailsDrawer = lazy(() => import('./components/DownloadDetailsDrawer').then((module) => ({ default: module.DownloadDetailsDrawer })));
const HistoryView = lazy(() => import('./components/HistoryView').then((module) => ({ default: module.HistoryView })));
const DiagnosticsView = lazy(() => import('./components/DiagnosticsView').then((module) => ({ default: module.DiagnosticsView })));
const SettingsView = lazy(() => import('./components/SettingsView').then((module) => ({ default: module.SettingsView })));
const NotificationCenterModal = lazy(() => import('./components/NotificationCenterModal').then((module) => ({ default: module.NotificationCenterModal })));

function makeCheckingEngine(): EngineInfo {
  return {
    available: false,
    version: '',
    path: '',
    status: 'checking',
    lastChecked: new Date().toISOString(),
  };
}

function createInitialCheckingEngineStatus(): EngineStatusMap {
  return {
    ytdlp: makeCheckingEngine(),
    spotdl: makeCheckingEngine(),
    ffmpeg: makeCheckingEngine(),
    ffprobe: makeCheckingEngine(),
    python3: makeCheckingEngine(),
  };
}

function applyThemeToDocument(theme: ThemeMode) {
  try {
    localStorage.setItem('vanta_theme', theme);
  } catch {
    // ignore storage errors
  }
  const prefersDark =
    typeof window !== 'undefined' &&
    window.matchMedia &&
    window.matchMedia('(prefers-color-scheme: dark)').matches;
  const shouldUseDark = theme === 'dark' || (theme === 'system' && prefersDark);
  document.documentElement.classList.toggle('dark', shouldUseDark);
}

export default function App() {
  const [activeTab, setActiveTab] = useState<ActiveTab>('downloads');
  const [scopeFilter, setScopeFilter] = useState<QueueScopeFilter>('all');
  const [tasks, setTasks] = useState<DownloadTask[]>([]);
  const [queues, setQueues] = useState<DownloadQueue[]>([{ id: 'main', name: 'Main Queue', is_default: true, is_paused: false, queue_order: 0, max_concurrent_downloads: 0, bandwidth_limit_kbps: 0 }]);
  const [selectedQueueId, setSelectedQueueId] = useState('all');
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);

  const [engineStatus, setEngineStatus] = useState<EngineStatusMap | null>(
    createInitialCheckingEngineStatus
  );
  const isRefreshingEnginesRef = useRef(false);
  const pendingEngineScanRef = useRef(false);
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [theme, setTheme] = useState<ThemeMode>(() => {
    try {
      const saved = localStorage.getItem('vanta_theme');
      if (saved === 'light' || saved === 'dark' || saved === 'system') return saved;
    } catch {
      // ignore
    }
    return 'dark';
  });

  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [searchQuery, setSearchQuery] = useState('');
  const [isSidebarCollapsed, setIsSidebarCollapsed] = useState(
    () => typeof window !== 'undefined' && window.innerWidth < 1024
  );
  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);

  // Modals & Clipboard
  const [isNotificationsOpen, setIsNotificationsOpen] = useState(false);
  const [isSafeCloseOpen, setIsSafeCloseOpen] = useState(false);
  const [clipboardUrl, setClipboardUrl] = useState<string | null>(null);
  const lastClipboardSeenRef = useRef<string>('');

  const [installProgress, setInstallProgress] = useState<Record<string, EngineInstallProgress>>({});
  const [isInstallingEngines, setIsInstallingEngines] = useState(false);
  const [engineInstallError, setEngineInstallError] = useState<string | null>(null);
  const composerReadyRef = useRef(false);
  const composerReadyWaitersRef = useRef<Array<() => void>>([]);

  const openNewDownloadWindow = useCallback(async (input: { url?: string; batchUrls?: string; browserCookies?: string } = {}) => {
    try {
      const label = 'new-download';
      const existing = await WebviewWindow.getByLabel(label);
      const defaultQueueId = selectedQueueId === 'all' ? 'main' : selectedQueueId;
      if (existing) {
        if (!composerReadyRef.current) {
          await new Promise<void>((resolve) => {
            const timeout = window.setTimeout(resolve, 1800);
            composerReadyWaitersRef.current.push(() => {
              window.clearTimeout(timeout);
              resolve();
            });
          });
        }
        await emit('new-download-set-input', { ...input, defaultQueueId });
        await existing.show();
        await existing.unminimize();
        await existing.setFocus();
        return;
      }
      const params = new URLSearchParams({ window: 'new-download', queueId: defaultQueueId });
      if (input.url) params.set('url', input.url);
      if (input.batchUrls) params.set('batchUrls', input.batchUrls);
      composerReadyRef.current = false;
      const composer = new WebviewWindow(label, {
        url: `index.html?${params.toString()}`,
        title: 'VANTA · New Download',
        width: 980, height: 820, minWidth: 760, minHeight: 620,
        resizable: true, center: true, focus: true, theme: 'dark',
      });
      composer.once('tauri://destroyed', () => { composerReadyRef.current = false; });
      composer.once('tauri://error', (event) => console.error('Could not open the separate new-download window:', event));
      if (input.browserCookies) {
        if (!composerReadyRef.current) {
          await new Promise<void>((resolve) => {
            const timeout = window.setTimeout(resolve, 1800);
            composerReadyWaitersRef.current.push(() => {
              window.clearTimeout(timeout);
              resolve();
            });
          });
        }
        await emit('new-download-set-browser-cookies', { browserCookies: input.browserCookies });
      }
    } catch (error) {
      console.error('Could not open the separate new-download window:', error);
    }
  }, [selectedQueueId]);

  // Apply theme whenever setting changes or OS color-scheme switches
  useEffect(() => {
    applyThemeToDocument(theme);
    if (theme !== 'system' || !window.matchMedia) return;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const handler = () => applyThemeToDocument('system');
    mq.addEventListener('change', handler);
    return () => mq.removeEventListener('change', handler);
  }, [theme]);

  useEffect(() => {
    if (!api.isTauri()) return;

    let unlisten: (() => void) | undefined;
    let cancelled = false;
    void listen<{ url?: string; urls?: string[]; title?: string; source?: string; cookies?: string }>('browser-download-request', async (event) => {
      const request = event.payload;
      const batchUrls = Array.isArray(request?.urls)
        ? request.urls.filter((value) => typeof value === 'string' && /^https?:\/\//i.test(value))
        : [];
      if (batchUrls.length > 0) {
        await openNewDownloadWindow({ batchUrls: [...new Set(batchUrls)].join('\n') });
      } else if (request?.url && /^https?:\/\//i.test(request.url)) {
        await openNewDownloadWindow({ url: request.url, browserCookies: request.cookies });
      }
    }).then((stop) => {
      if (cancelled) stop();
      else unlisten = stop;
    });
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, [openNewDownloadWindow]);

  useEffect(() => {
    if (!api.isTauri()) return;

    let stopReady: (() => void) | undefined;
    let stopSettings: (() => void) | undefined;
    let stopCreated: (() => void) | undefined;
    let cancelled = false;
    void listen('new-download-window-ready', () => {
      composerReadyRef.current = true;
      const waiters = composerReadyWaitersRef.current.splice(0);
      waiters.forEach((resolve) => resolve());
    }).then((stop) => { if (cancelled) stop(); else stopReady = stop; });
    void listen('new-download-open-cookie-settings', async () => {
      setActiveTab('settings');
      try {
        const mainWindow = getCurrentWindow();
        await mainWindow.show();
        await mainWindow.unminimize();
        await mainWindow.setFocus();
      } catch (error) {
        console.error('Could not focus the main settings window:', error);
      }
    }).then((stop) => { if (cancelled) stop(); else stopSettings = stop; });
    void listen('new-download-task-created', () => {
      setActiveTab('downloads');
      setScopeFilter('all');
    }).then((stop) => { if (cancelled) stop(); else stopCreated = stop; });
    return () => {
      cancelled = true;
      stopReady?.();
      stopSettings?.();
      stopCreated?.();
    };
  }, []);

  useEffect(() => {
    const syncLayout = () => setIsSidebarCollapsed(window.innerWidth < 1024);
    syncLayout();
    window.addEventListener('resize', syncLayout, { passive: true });
    return () => window.removeEventListener('resize', syncLayout);
  }, []);

  // Disable the browser/WebView context menu on the app surface while preserving
  // native editing menus in text fields so copy/paste remains available.
  useEffect(() => {
    const handleContextMenu = (event: MouseEvent) => {
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest('input, textarea, [contenteditable="true"], [data-native-context-menu="true"]')) return;
      event.preventDefault();
    };
    const preventMediaDrag = (event: DragEvent) => {
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest('img, video, audio, [data-media-thumbnail]')) event.preventDefault();
    };
    document.addEventListener('contextmenu', handleContextMenu, true);
    document.addEventListener('dragstart', preventMediaDrag, true);
    return () => {
      document.removeEventListener('contextmenu', handleContextMenu, true);
      document.removeEventListener('dragstart', preventMediaDrag, true);
    };
  }, []);

  // Global keyboard shortcuts (Ctrl/Cmd+N for New Download, Escape to close inspector)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'n') {
        e.preventDefault();
        void openNewDownloadWindow();
      } else if (e.key === 'Escape' && !isNotificationsOpen && !isSafeCloseOpen) {
        setSelectedTaskId(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [openNewDownloadWindow, isNotificationsOpen, isSafeCloseOpen]);

  // Opt-in clipboard monitor. Read only while the desktop window is visible and
  // focused; this avoids background polling and keeps clipboard access user-controlled.
  useEffect(() => {
    if (!settings?.clipboard_monitoring) {
      setClipboardUrl(null);
      return;
    }

    let disposed = false;
    let checking = false;
    const checkClipboard = async () => {
      if (disposed || checking || document.visibilityState !== 'visible' || !document.hasFocus()) return;
      checking = true;
      try {
        const text = (await api.readClipboardText()).trim();
        if (disposed || !text || text === lastClipboardSeenRef.current) return;

        const isSpotifyUri = /^spotify:(?:track|album|playlist|artist):[a-zA-Z0-9]+$/i.test(text);
        let isHttpUrl = false;
        if (/^https?:\/\//i.test(text)) {
          try {
            const parsed = new URL(text);
            isHttpUrl = Boolean(parsed.hostname) && !parsed.username && !parsed.password;
          } catch {
            isHttpUrl = false;
          }
        }

        if (isSpotifyUri || isHttpUrl) {
          lastClipboardSeenRef.current = text;
          setClipboardUrl(text);
        }
      } catch {
        // Clipboard permission may be denied by the WebView; retry on the next focus tick.
      } finally {
        checking = false;
      }
    };

    const handleFocus = () => { void checkClipboard(); };
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') void checkClipboard();
    };

    void checkClipboard();
    const pollId = window.setInterval(() => { void checkClipboard(); }, 1800);
    window.addEventListener('focus', handleFocus);
    document.addEventListener('visibilitychange', handleVisibility);

    return () => {
      disposed = true;
      window.clearInterval(pollId);
      window.removeEventListener('focus', handleFocus);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [settings?.clipboard_monitoring]);

  const executeNativeClose = async () => {
    try {
      if (typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window) {
        await api.exitApp();
      }
    } catch (err) {
      console.warn('Native application exit failed', err);
    }
  };

  const activeCount = tasks.filter((t) => isActiveTaskStatus(t.status)).length;

  const handleInitiateClose = async () => {
    if (settings?.tray_minimize_on_close && typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window) {
      await getCurrentWindow().hide().catch(() => executeNativeClose());
      return;
    }
    if (activeCount > 0) {
      setIsSafeCloseOpen(true);
    } else {
      executeNativeClose();
    }
  };

  const handleConfirmExit = async () => {
    setIsSafeCloseOpen(false);
    await api.pauseAll();
    executeNativeClose();
  };

  const runEngineScan = async (forceRefresh: boolean, isStillMounted?: () => boolean) => {
    if (isRefreshingEnginesRef.current) {
      // Never drop a forced refresh requested after an install/update. Queue one
      // fresh scan so the UI cannot retain the pre-update engine version.
      if (forceRefresh) pendingEngineScanRef.current = true;
      return;
    }
    isRefreshingEnginesRef.current = true;
    try {
      const status = await api.getEngineStatus(forceRefresh);
      if (!isStillMounted || isStillMounted()) {
        setEngineStatus(status);
      }
    } catch (err) {
      console.error('Engine status scan failed:', err);
    } finally {
      isRefreshingEnginesRef.current = false;
      if (pendingEngineScanRef.current) {
        pendingEngineScanRef.current = false;
        void runEngineScan(true, isStillMounted);
      }
    }
  };

  useEffect(() => {
    let mounted = true;

    runEngineScan(false, () => mounted);
    api
      .getSettings()
      .then((s) => {
        if (!mounted) return;
        setSettings(s);
        if (s.theme === 'dark' || s.theme === 'light' || s.theme === 'system') {
          setTheme(s.theme);
        }
      })
      .catch(console.error);
    api.getTasks().then((nextTasks) => {
      if (!mounted) return;
      setTasks(nextTasks);
      if (nextTasks.length > 0) setSelectedTaskId((current) => current || nextTasks[0].id);
    }).catch(console.error);
    api.getQueues().then((next) => {
      if (!mounted) return;
      setQueues(next);
      setSelectedQueueId((current) => current === 'all' || next.some((queue) => queue.id === current) ? current : 'main');
    }).catch(console.error);
    api.getNotifications().then((n) => mounted && setNotifications(n)).catch(console.error);

    const unsubscribe = api.subscribeEvents({
      onInit: (data) => {
        if (!mounted) return;
        setTasks(data.tasks);
        setSettings(data.settings);
        if (data.settings?.theme) {
          setTheme(data.settings.theme);
        }
      },
      onTaskUpdated: (updatedTask) => {
        if (!mounted) return;
        setTasks((prev) => {
          const index = prev.findIndex((t) => t.id === updatedTask.id);
          if (index >= 0) {
            const next = [...prev];
            next[index] = updatedTask;
            return next;
          }
          return [updatedTask, ...prev];
        });
      },
      onTaskAdded: (newTask) => {
        if (!mounted) return;
        setTasks((prev) => [newTask, ...prev.filter((t) => t.id !== newTask.id)]);
      },
      onTaskDeleted: ({ id }) => {
        if (!mounted) return;
        setTasks((prev) => prev.filter((t) => t.id !== id));
        setSelectedTaskId((cur) => (cur === id ? null : cur));
      },
      onTasksCleared: (remainingTasks) => {
        if (!mounted) return;
        setTasks(remainingTasks);
      },
      onNotification: (notif) => {
        if (!mounted) return;
        setNotifications((prev) => [notif, ...prev.filter((item) => item.id !== notif.id)]);
      },
      onSettingsUpdated: (newSettings) => {
        if (!mounted) return;
        setSettings(newSettings);
        if (newSettings.theme) {
          setTheme(newSettings.theme);
        }
      },
      onEngineInstallProgress: (progress) => {
        if (!mounted) return;
        setInstallProgress((prev) => ({
          ...prev,
          [progress.engine]: progress,
        }));
      },
    });

    return () => {
      mounted = false;
      unsubscribe();
    };
  }, []);



  const handleQuickInspect = (url: string) => {
    setClipboardUrl(null);
    void openNewDownloadWindow({ url });
  };

  const openProgressWindow = async (taskId: string) => {
    try {
      const label = 'download-progress';
      const existing = await WebviewWindow.getByLabel(label);
      if (existing) {
        await emit('download-progress-select-task', { taskId });
        await existing.show();
        await existing.unminimize();
        await existing.setFocus();
        return;
      }
      const window = new WebviewWindow(label, {
        url: `index.html?window=progress&taskId=${encodeURIComponent(taskId)}`,
        title: 'VANTA · Download Progress',
        width: 760,
        height: 680,
        minWidth: 560,
        minHeight: 480,
        resizable: true,
        center: true,
        focus: true,
        theme: 'dark',
      });
      window.once('tauri://error', (event) => {
        console.error('Could not open the separate download progress window:', event);
      });
    } catch (error) {
      console.error('Could not open the separate download progress window:', error);
    }
  };

  const handleSaveSettings = async (patch: Partial<AppSettings>): Promise<AppSettings> => {
    const prevTheme = theme;
    if (patch.theme) {
      setTheme(patch.theme);
    }
    try {
      const saved = await api.updateSettings(patch);
      setSettings(saved);
      if (saved.theme) {
        setTheme(saved.theme);
      }
      return saved;
    } catch (err) {
      setTheme(prevTheme);
      throw err;
    }
  };

  const handleResetSettings = async (): Promise<AppSettings> => {
    const reset = await api.resetSettings();
    setSettings(reset);
    if (reset.theme) {
      setTheme(reset.theme);
    }
    return reset;
  };

  const handleCycleTheme = () => {
    const order: ThemeMode[] = ['dark', 'light', 'system'];
    const next = order[(order.indexOf(theme) + 1) % order.length];
    setTheme(next);
    handleSaveSettings({ theme: next }).catch(() => {});
  };

  const handleInstallAllEngines = async (force = false) => {
    setIsInstallingEngines(true);
    setEngineInstallError(null);
    try {
      const res = await api.installAllEngines(true, force);
      await runEngineScan(true);
      const failures = res.results.filter((r) => !r.success);
      if (failures.length > 0) {
        setEngineInstallError(failures.map((f) => `${f.engine}: ${f.message}`).join(' | '));
      }
    } catch (err: any) {
      setEngineInstallError(err?.message || 'Failed to install managed engines');
    } finally {
      setIsInstallingEngines(false);
    }
  };

  const selectedTask = tasks.find((t) => t.id === selectedTaskId) || null;
  const pausedCount = tasks.filter((task) => task.status === 'paused').length;

  const handleDeleteSelectedTask = async () => {
    if (!selectedTask) return;
    try {
      await api.deleteTask(selectedTask.id, false);
      setSelectedTaskId(null);
    } catch (error) {
      window.alert(error instanceof Error ? error.message : 'Could not remove the selected download.');
    }
  };

  return (
    <div className="flex flex-col h-dvh min-h-0 w-full min-w-0 overflow-hidden bg-[var(--vanta-bg)] text-[var(--vanta-text)]">
      <TitleBar activeDownloadsCount={activeCount} onRequestClose={handleInitiateClose} />
      <AppMenuBar
        theme={theme}
        onNewDownload={() => {
          void openNewDownloadWindow();
        }}
        onPauseAll={() => { void api.pauseAll(); }}
        onResumeAll={() => { void api.resumeAll(); }}
        onOpenHistory={() => setActiveTab('history')}
        onOpenDiagnostics={() => setActiveTab('diagnostics')}
        onOpenSettings={() => setActiveTab('settings')}
        onOpenNotifications={() => setIsNotificationsOpen(true)}
        onCycleTheme={handleCycleTheme}
        onExit={handleInitiateClose}
      />

      <div className="flex flex-1 min-h-0 w-full overflow-hidden">
        <Sidebar
          activeTab={activeTab}
          setActiveTab={setActiveTab}
          engineStatus={engineStatus}
          tasks={tasks}
          queues={queues}
          selectedQueueId={selectedQueueId}
          onSelectQueue={(id) => setSelectedQueueId(id)}
          onQueuesChanged={(next) => {
            setQueues(next);
            setSelectedQueueId((current) => current === 'all' || next.some((queue) => queue.id === current) ? current : 'main');
          }}
          scopeFilter={scopeFilter}
          setScopeFilter={setScopeFilter}
          isCollapsed={isSidebarCollapsed}
          setIsCollapsed={setIsSidebarCollapsed}
          isMobileOpen={isMobileMenuOpen}
          setIsMobileOpen={setIsMobileMenuOpen}
        />

        <div className="flex flex-col flex-1 min-w-0 h-full overflow-hidden">
          <TopBar
            onOpenNewDownload={() => {
              void openNewDownloadWindow();
            }}
            onAddUrl={(url) => {
              void openNewDownloadWindow({ url });
            }}
            onOpenNotifications={async () => {
              setIsNotificationsOpen(true);
              try {
                await api.markAllNotificationsRead();
                setNotifications((prev) => prev.map((item) => ({ ...item, isRead: true })));
              } catch (error) {
                console.error('Failed to mark notifications as read:', error);
              }
            }}
            unreadNotificationsCount={notifications.filter((item) => !item.isRead).length}
            searchQuery={searchQuery}
            setSearchQuery={setSearchQuery}
            theme={theme}
            onCycleTheme={handleCycleTheme}
            onToggleMobileMenu={() => setIsMobileMenuOpen((v) => !v)}
            showDownloadEntry={activeTab !== 'settings'}
          />

          {activeTab === 'downloads' && (
            <ActionToolbar
              selectedTask={selectedTask}
              activeCount={activeCount}
              pausedCount={pausedCount}
              onPauseSelected={() => { if (selectedTask) void api.pauseTask(selectedTask.id); }}
              onResumeSelected={() => { if (selectedTask) void api.resumeTask(selectedTask.id); }}
              onRetrySelected={() => { if (selectedTask) void api.retryTask(selectedTask.id); }}
              onDeleteSelected={() => { void handleDeleteSelectedTask(); }}
              onPauseAll={() => { void api.pauseAll(); }}
              onResumeAll={() => { void api.resumeAll(); }}
            />
          )}

          <div className="flex flex-col flex-1 min-h-0 overflow-hidden relative">
            <main className="flex-1 min-w-0 min-h-0 overflow-y-auto p-3 sm:p-5 pb-5 select-text">
              {activeTab === 'downloads' && (
                <ClipboardMonitorBanner
                  detectedUrl={clipboardUrl}
                  onInspect={handleQuickInspect}
                  onDismiss={() => setClipboardUrl(null)}
                />
              )}

              {activeTab === 'downloads' && (
                <DownloadCenterView
                  tasks={tasks}
                  queues={queues}
                  selectedQueueId={selectedQueueId}
                  onSelectQueue={(id) => {
                    setSelectedQueueId(id);
                    setScopeFilter('all');
                  }}
                  onTasksChanged={setTasks}
                  engineStatus={engineStatus}
                  scopeFilter={scopeFilter}
                  searchQuery={searchQuery}
                  onSelectTask={(t) => setSelectedTaskId(t.id)}
                  onOpenNewDownload={() => {
                    void openNewDownloadWindow();
                  }}
                  onPauseTask={(id) => api.pauseTask(id)}
                  onResumeTask={(id) => api.resumeTask(id)}
                  onCancelTask={(id) => api.cancelTask(id)}
                  onRetryTask={(id) => api.retryTask(id)}
                  onDeleteTask={(id, deleteFile) => api.deleteTask(id, deleteFile)}
                  onPauseAll={() => api.pauseAll()}
                  onResumeAll={() => api.resumeAll()}
                  onClearCompleted={(deleteFiles) => api.clearCompleted(deleteFiles)}
                  onClearFailed={() => api.clearFailed()}
                  onInstallEngines={() => handleInstallAllEngines(false)}
                  isInstallingEngines={isInstallingEngines}
                  engineInstallError={engineInstallError}
                  installProgress={installProgress}
                />
              )}

              {activeTab === 'history' && (
                <Suspense fallback={<div className="p-6 text-sm text-[var(--vanta-muted)]">Loading view…</div>}>
                <HistoryView
                  tasks={tasks}
                  onClearHistory={(deleteFiles) => api.clearCompleted(deleteFiles)}
                  onDeleteTask={(id, deleteFile) => api.deleteTask(id, deleteFile)}
                  onDeleteFile={(id) => api.deleteDownloadedFile(id)}
                  onSelectTask={(t) => setSelectedTaskId(t.id)}
                  onImportHistory={async (records) => {
                    const updated = await api.importHistory(records);
                    setTasks(updated);
                    return updated;
                  }}
                />
                </Suspense>
              )}

              {activeTab === 'diagnostics' && (
                <Suspense fallback={<div className="p-6 text-sm text-[var(--vanta-muted)]">Loading view…</div>}>
                <DiagnosticsView
                  engineStatus={engineStatus}
                  onRefresh={() => runEngineScan(true)}
                  installProgress={installProgress}
                />
                </Suspense>
              )}

              {activeTab === 'settings' && (
                <Suspense fallback={<div className="p-6 text-sm text-[var(--vanta-muted)]">Loading view…</div>}>
                <SettingsView
                  settings={settings}
                  onSaveSettings={handleSaveSettings}
                  onResetSettings={handleResetSettings}
                />
                </Suspense>
              )}
            </main>

            {/* Keep the download inspector inside the download workspace only. */}
            {activeTab === 'downloads' && selectedTask && (
              <Suspense fallback={null}>
                <DownloadDetailsDrawer
                task={selectedTask}
                onClose={() => setSelectedTaskId(null)}
                onRetryTask={(id) => api.retryTask(id)}
                onOpenProgress={() => { if (selectedTask) void openProgressWindow(selectedTask.id); }}
              />
                </Suspense>
              )}
          </div>
        </div>
      </div>

      <StatusBar tasks={tasks} />

      {/* Notifications Modal */}
      <Suspense fallback={null}>
        <NotificationCenterModal
        isOpen={isNotificationsOpen}
        onClose={() => setIsNotificationsOpen(false)}
        notifications={notifications}
        onClearAll={async () => {
          await api.clearNotifications();
          setNotifications([]);
        }}
        onMarkAllRead={async () => {
          await api.markAllNotificationsRead();
          setNotifications((prev) => prev.map((item) => ({ ...item, isRead: true })));
        }}
      />
      </Suspense>

      {/* Safe Close Confirmation */}
      <SafeCloseDialog
        isOpen={isSafeCloseOpen}
        activeCount={activeCount}
        onCancel={() => setIsSafeCloseOpen(false)}
        onConfirmExit={handleConfirmExit}
      />
    </div>
  );
}
