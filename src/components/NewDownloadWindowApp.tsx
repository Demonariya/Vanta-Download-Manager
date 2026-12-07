import React, { useEffect, useState } from 'react';
import { emit, listen } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { NewDownloadModal } from './NewDownloadModal';
import { api } from '../services/api';
import type { AppSettings, DownloadQueue, DownloadTask } from '../types';

interface ComposerInput {
  url?: string;
  batchUrls?: string;
  browserCookies?: string;
  defaultQueueId?: string;
}

export const NewDownloadWindowApp: React.FC = () => {
  const params = new URLSearchParams(window.location.search);
  const [input, setInput] = useState<ComposerInput>(() => ({
    url: params.get('url') || '',
    batchUrls: params.get('batchUrls') || '',
    browserCookies: '',
    defaultQueueId: params.get('queueId') || 'main',
  }));
  const [sessionKey, setSessionKey] = useState(0);
  const [tasks, setTasks] = useState<DownloadTask[]>([]);
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [queues, setQueues] = useState<DownloadQueue[]>([]);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let mounted = true;
    let unlistenInput: (() => void) | undefined;
    let unlistenCookies: (() => void) | undefined;
    if (api.isTauri()) {
      void Promise.all([
        listen<ComposerInput>('new-download-set-input', (event) => {
          setInput({
            url: event.payload.url || '',
            batchUrls: event.payload.batchUrls || '',
            browserCookies: event.payload.browserCookies || '',
            defaultQueueId: event.payload.defaultQueueId || 'main',
          });
          setSessionKey((value) => value + 1);
        }),
        listen<{ browserCookies?: string }>('new-download-set-browser-cookies', (event) => {
          setInput((current) => ({ ...current, browserCookies: event.payload.browserCookies || '' }));
        }),
      ]).then(([stopInput, stopCookies]) => {
        if (mounted) {
          unlistenInput = stopInput;
          unlistenCookies = stopCookies;
          void emit('new-download-window-ready');
        } else {
          stopInput();
          stopCookies();
        }
      });
    }

    Promise.all([api.getTasks(), api.getSettings(), api.getQueues()])
      .then(([nextTasks, nextSettings, nextQueues]) => {
        if (!mounted) return;
        setTasks(nextTasks);
        setSettings(nextSettings);
        setQueues(nextQueues);
        setReady(true);
      })
      .catch((reason) => {
        if (!mounted) return;
        setError(reason instanceof Error ? reason.message : 'Could not initialize the download composer.');
      });

    return () => {
      mounted = false;
      unlistenInput?.();
      unlistenCookies?.();
    };
  }, []);

  const closeWindow = () => {
    const window = getCurrentWindow();
    void window.close().catch(async (closeError) => {
      console.error('Could not close the new-download window:', closeError);
      try {
        await window.hide();
      } catch (hideError) {
        console.error('Could not hide the new-download window:', hideError);
      }
    });
  };

  const refreshTasks = async () => {
    try {
      setTasks(await api.getTasks());
      await emit('new-download-task-created');
    } catch (reason) {
      console.error('Could not refresh tasks after creating a download:', reason);
    }
  };

  if (!ready) {
    return (
      <div className="flex h-dvh w-full items-center justify-center bg-[var(--vanta-bg)] text-[var(--vanta-text)]">
        <div className="text-sm text-[var(--vanta-muted)]">{error || 'Preparing download workspace…'}</div>
      </div>
    );
  }

  return (
    <div className="h-dvh w-full overflow-hidden bg-[var(--vanta-bg)]">
      <NewDownloadModal
        key={sessionKey}
        isOpen
        onClose={closeWindow}
        initialUrl={input.url}
        initialBatchUrls={input.batchUrls}
        initialBrowserCookies={input.browserCookies}
        tasks={tasks}
        settings={settings}
        queues={queues}
        defaultQueueId={input.defaultQueueId || 'main'}
        onTaskCreated={refreshTasks}
        onOpenCookieSettings={async () => {
          await emit('new-download-open-cookie-settings');
          closeWindow();
        }}
      />
    </div>
  );
};
