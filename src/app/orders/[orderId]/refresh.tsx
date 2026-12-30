'use client';

import { useRouter } from 'next/navigation';
import { useEffect } from 'react';

/**
 * Draws nothing. While `running`, asks the server for the page again every `everyMs`, in place, with no reload: the order's page then
 * shows a new stage, a count gone up, or the book ready or ended within that time (feature-03 AC2: within 10 seconds).
 */
export function Refresh({ running, everyMs }: { running: boolean; everyMs: number }) {
  const router = useRouter();
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => router.refresh(), everyMs);
    return () => clearInterval(timer);
  }, [running, everyMs, router]);
  return null;
}
