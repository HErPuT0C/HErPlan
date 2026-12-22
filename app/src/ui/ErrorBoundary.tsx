import { Bug, TriangleAlert } from 'lucide-react';
import { Component, useState, type ReactNode } from 'react';
import { t } from '../i18n';
import { Button, EmptyState } from './components';
import { ReportDialog } from './report/ReportDialog';

interface Props {
  title: string;
  text: string;
  /** Buttons beside "Try again" and "Report a bug". */
  actions?: ReactNode;
  children: ReactNode;
}

/**
 * Something could not be drawn (1.0.1): the place it was in says so. Without this React takes the whole
 * interface away, and an empty window can only be closed.
 */
export class ErrorBoundary extends Component<Props, { error: unknown; failed: boolean }> {
  state = { error: null as unknown, failed: false };

  static getDerivedStateFromError(error: unknown) {
    return { error, failed: true };
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return <Failed {...this.props} error={this.state.error} onRetry={() => this.setState({ failed: false })} />;
  }
}

function Failed({
  title,
  text,
  actions,
  error,
  onRetry,
}: Omit<Props, 'children'> & { error: unknown; onRetry: () => void }) {
  const [report, setReport] = useState(false);
  return (
    <div className="crashed" role="alert">
      <EmptyState
        icon={<TriangleAlert size={40} strokeWidth={1.5} />}
        title={title}
        text={
          <>
            {text}
            <br />
            <code>{error instanceof Error ? error.message : String(error)}</code>
          </>
        }
        actions={
          <>
            <Button variant="primary" onClick={onRetry}>
              {t('common.retry')}
            </Button>
            {actions}
            <Button icon={<Bug size={16} />} onClick={() => setReport(true)}>
              {t('report.title')}
            </Button>
          </>
        }
      />
      <ReportDialog open={report} onClose={() => setReport(false)} />
    </div>
  );
}
