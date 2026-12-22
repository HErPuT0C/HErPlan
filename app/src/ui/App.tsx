import { useSyncExternalStore } from 'react';
import { useAtom } from '../core/useStore';
import { t, useLocale } from '../i18n';
import { closeProject, currentProject } from '../state/project';
import { Button, toast, ToastRegion } from './components';
import { CanvasBench } from './dev/CanvasBench';
import { Showcase } from './dev/Showcase';
import { StartScreen } from './start/StartScreen';
import { Tour } from './tour/Tour';
import { AssetDragGhost } from './assetDrag';
import { ErrorBoundary } from './ErrorBoundary';
import { errorText } from './errors';
import { Workspace } from './workspace/Workspace';
import './app.css';

function subscribeHash(listener: () => void) {
  window.addEventListener('hashchange', listener);
  return () => window.removeEventListener('hashchange', listener);
}

/** Back to the start screen from a project that could not be shown. */
async function leaveProject(): Promise<void> {
  try {
    await closeProject();
  } catch (e) {
    toast({
      kind: 'error',
      text: t('project.closeFailed', { reason: errorText(e) }),
      action: { label: t('project.closeDiscard'), run: () => void closeProject({ discard: true }) },
    });
  }
}

export function App() {
  // Every text comes from t(); re-rendering the tree on a language change updates all of it.
  useLocale();
  const project = useAtom(currentProject);
  const hash = useSyncExternalStore(subscribeHash, () => window.location.hash);

  return (
    <>
      {hash === '#/dev/components' ? (
        <Showcase />
      ) : hash.startsWith('#/dev/canvas-bench') ? (
        <CanvasBench />
      ) : project ? (
        <ErrorBoundary
          key={project.dir}
          title={t('crash.projectTitle')}
          text={t('crash.projectText')}
          actions={<Button onClick={() => void leaveProject()}>{t('project.close')}</Button>}
        >
          <Workspace project={project} />
        </ErrorBoundary>
      ) : (
        <StartScreen />
      )}
      <Tour />
      <AssetDragGhost />
      <ToastRegion />
    </>
  );
}
