import { useState, useEffect, useCallback, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { Target, AlertCircle } from 'lucide-react';
import toast from 'react-hot-toast';
import { EmptyState, DevelopmentSkeleton } from '../components/common';
import { PlanCard } from '../components/development';
import { API_BASE } from '../lib/apiBase';

const FILTERS = [
  { id: 'all', label: 'All' },
  { id: 'active', label: 'Active' },
  { id: 'draft', label: 'Draft' },
  { id: 'completed', label: 'Completed' },
  { id: 'cancelled', label: 'Cancelled' },
];

/**
 * DevelopmentPage - Read-only IDP listing page
 * Shows all development plans with filter chips and a card grid.
 * All CRUD operations are handled in Settings > Development tab.
 */
export default function DevelopmentPage() {
  const navigate = useNavigate();
  const [plans, setPlans] = useState([]);
  const [initialLoading, setInitialLoading] = useState(true);
  const [filter, setFilter] = useState('all');
  const [visible, setVisible] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const isFirstLoad = useRef(true);
  // Only the latest request may update the page: a quick filter change must not
  // show an earlier filter's answer (#175).
  const latestRequest = useRef(0);

  const fetchPlans = useCallback(async (signal) => {
    const request = ++latestRequest.current;
    const isLatest = () => request === latestRequest.current && !signal?.aborted;
    try {
      const url = filter === 'all'
        ? `${API_BASE}/api/development-plans`
        : `${API_BASE}/api/development-plans?status=${filter}`;
      const res = await fetch(url, { signal });
      if (!res.ok) throw new Error('Failed to fetch plans');
      const data = await res.json();
      if (!isLatest()) return;
      // Sort: active first, then cancelled, completed, draft last
      const statusOrder = { active: 0, cancelled: 1, completed: 2, draft: 3 };
      data.sort((a, b) => (statusOrder[a.status] ?? 1) - (statusOrder[b.status] ?? 1));

      // Fade out, update, fade in
      setVisible(false);
      // Small delay for fade-out, then update data
      setTimeout(() => {
        if (!isLatest()) return;
        setPlans(data);
        setLoadError(false);
        setInitialLoading(false);
        isFirstLoad.current = false;
        // Fade in after data update
        requestAnimationFrame(() => setVisible(true));
      }, isFirstLoad.current ? 0 : 150);
    } catch (err) {
      if (err?.name === 'AbortError' || !isLatest()) return;
      // Say so on the page instead of leaving it blank (#175).
      toast.error('Failed to load development plans');
      setLoadError(true);
      setInitialLoading(false);
      setVisible(true);
    }
  }, [filter]);

  useEffect(() => {
    const controller = new AbortController();
    fetchPlans(controller.signal);
    return () => controller.abort();
  }, [fetchPlans]);

  return (
    <div className="min-h-full bg-gray-50 -m-6 p-6 space-y-6 animate-fade-in">
      {/* Header */}
      <div>
        <h1 className="text-2xl font-light text-slate-800">Development Plans</h1>
        <p className="text-sm text-gray-500 mt-1">
          Individual development plans to grow your team
        </p>
      </div>

      {/* Filter chips */}
      <div className="flex gap-2">
        {FILTERS.map(f => (
          <button
            key={f.id}
            onClick={() => setFilter(f.id)}
            aria-pressed={filter === f.id}
            className={`px-3 py-1.5 rounded-full text-sm font-medium transition-colors ${
              filter === f.id
                ? 'bg-primary text-white'
                : 'bg-white text-gray-600 border border-gray-200 hover:bg-gray-50'
            }`}
          >
            {f.label}
          </button>
        ))}
      </div>

      {/* Content */}
      {initialLoading ? (
        <DevelopmentSkeleton />
      ) : loadError ? (
        <div role="alert" className="flex flex-col items-center justify-center py-16 text-center">
          <AlertCircle size={40} className="text-critical mb-3" />
          <p className="text-gray-700">Development plans could not be loaded.</p>
          <button onClick={() => fetchPlans()} className="mt-3 text-primary hover:underline">
            Try again
          </button>
        </div>
      ) : plans.length === 0 ? (
        <div className={`transition-opacity duration-200 ${visible ? 'opacity-100' : 'opacity-0'}`}>
          <EmptyState
            icon={Target}
            title="No development plans yet"
            description={
              filter === 'all'
                ? 'No development plans have been created.\nCreate plans in Settings \u2192 Development.'
                : `No ${filter} plans found.\nCreate plans in Settings \u2192 Development.`
            }
          />
        </div>
      ) : (
        <div
          className={`grid grid-cols-1 sm:grid-cols-2 gap-4 transition-opacity duration-200 ${visible ? 'opacity-100' : 'opacity-0'}`}
        >
          {plans.map(plan => (
            <PlanCard key={plan.id} plan={plan} />
          ))}
        </div>
      )}
    </div>
  );
}
