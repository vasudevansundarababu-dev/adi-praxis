'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { mutate } from '@/lib/client-api';

export function DeleteProjectButton({ id, name }: { id: string; name: string }) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function remove() {
    if (!window.confirm(`Permanently delete "${name}" and its tasks, submissions, Setup revisions and rule library? This cannot be undone.`)) return;
    setError(null);
    setPending(true);
    try {
      const result = await mutate('DELETE', `/projects/${id}`);
      if (result.ok) router.replace('/projects');
      else setError(result.error);
    } catch {
      setError('The project could not be deleted.');
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="mt-6">
      <button type="button" disabled={pending} onClick={remove} className="btn btn-secondary text-error">
        Delete project
      </button>
      {error && <p role="alert" className="text-sm text-error">{error}</p>}
    </div>
  );
}
