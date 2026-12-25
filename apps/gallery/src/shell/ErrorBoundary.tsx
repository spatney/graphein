import { Component, type ReactNode } from 'react';

interface State {
  error: Error | null;
}

/** Keeps a failure on one page from taking the rest of the site with it. */
export class ErrorBoundary extends Component<{ children: ReactNode }, State> {
  override state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  override render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <div role="alert" className="max-w-xl px-5 py-12">
        <h1 className="title text-34">This page stopped working</h1>
        <p className="mt-3 text-16">{error.message}</p>
        <button type="button" className="button mt-6" data-primary onClick={() => window.location.reload()}>
          Reload the page
        </button>
      </div>
    );
  }
}
