import type { ReactNode } from 'react';

export type StateBannerTone = 'neutral' | 'auth' | 'error' | 'loading';

export interface StateBannerProps {
  Tone: StateBannerTone;
  Title: string;
  Description: string;
  CodeHint?: string;
  Actions?: ReactNode;
  TestId?: string;
}

/** Accessible empty, loading, authentication, and error state view (zero mock fallbacks). */
export function StateBanner(props: StateBannerProps) {
  const { Tone, Title, Description, CodeHint, Actions, TestId } = props;
  const role = Tone === 'error' || Tone === 'auth' ? 'alert' : 'status';

  return (
    <section
      className="showcase-state-card"
      data-tone={Tone}
      role={role}
      aria-live={Tone === 'error' || Tone === 'auth' ? 'assertive' : 'polite'}
      data-testid={TestId}
    >
      <h2 className="showcase-state-title">{Title}</h2>
      <p className="showcase-state-body">{Description}</p>
      {CodeHint ? <pre className="showcase-code-block">{CodeHint}</pre> : null}
      {Actions ? <div className="showcase-state-actions">{Actions}</div> : null}
    </section>
  );
}
