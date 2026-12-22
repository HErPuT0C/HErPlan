import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { setLocale } from '../i18n';
import { ErrorBoundary } from './ErrorBoundary';

describe('something that cannot be drawn', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('says so in its place, the rest stays, and it can be tried again', () => {
    setLocale('ru');
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    let broken = true;
    const Part = () => {
      if (broken) throw new TypeError('n.lines is not iterable');
      return <p>Всё на месте</p>;
    };
    render(
      <>
        <button type="button">Рядом</button>
        <ErrorBoundary title="Не получилось" text="Файлы на месте." actions={<button type="button">Закрыть</button>}>
          <Part />
        </ErrorBoundary>
      </>,
    );
    expect(screen.getByRole('alert').textContent).toContain('n.lines is not iterable');
    expect(screen.getByRole('button', { name: 'Рядом' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Закрыть' })).toBeTruthy();
    broken = false;
    fireEvent.click(screen.getByRole('button', { name: 'Повторить' }));
    expect(screen.getByText('Всё на месте')).toBeTruthy();
  });
});
