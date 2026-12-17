import { useState, useMemo } from 'react';
import { TrendingUp, Activity, Calendar, ChevronDown, Check, LifeBuoy } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import StatCard from '../components/common/StatCard';
import EvolutionChart from '../components/evolution/EvolutionChart';
import EvolutionList from '../components/evolution/EvolutionList';
import { useEvolutionData } from '../hooks/useEvolutionData';
import { EvolutionSkeleton } from '../components/common/LoadingSkeleton';
import { CRITICAL_REQUIRED_LEVEL } from '../lib/skillsLogic';
import {
  transformChartData,
  transformEmployeesForList,
  getTopImprover,
  getSupportCount,
  getSupportTrend,
  calculateTeamVelocity
} from '../lib/evolutionLogic';

/**
 * EvolutionPage - Historical Trends & Team Evolution
 * 
 * Displays key metrics about team growth, top performers, and retention risks
 * using real data from the Evolution API.
 */
export default function EvolutionPage() {
  const navigate = useNavigate();
  const [isDropdownOpen, setIsDropdownOpen] = useState(false);

  // Fetch evolution data from API
  const { data, loading, error, timeRange, setTimeRange } = useEvolutionData('12m');

  const timeOptions = [
    { id: '6m', label: 'Last 6 Months' },
    { id: '12m', label: 'Last 12 Months' },
    { id: '24m', label: 'Last 24 Months' },
    { id: 'ytd', label: 'Year to Date (YTD)' },
    { id: 'all', label: 'All History' },
  ];

  const selectedOption = timeOptions.find(o => o.id === timeRange);

  // Transform API data for components. Memoized on the data: EvolutionChart redraws
  // its animation whenever `data` changes identity, so local state (the period menu)
  // must not hand it a new array on every render.
  const chartData = useMemo(() => (data ? transformChartData(data.chartData) : []), [data]);
  const collaboratorsData = useMemo(() => (data ? transformEmployeesForList(data.employees) : []), [data]);
  const topImprover = data ? getTopImprover(data.insights) : null;
  const attentionCount = data ? getSupportCount(data.insights) : 0;
  const attentionTrend = data ? getSupportTrend(data.insights) : null;
  const teamVelocity = chartData.length > 0 ? calculateTeamVelocity(chartData) : { current: null, delta: null };

  // Use API meta for maturity index if available
  const maturityIndex = data?.meta?.currentMaturityIndex ?? teamVelocity.current;
  const periodDelta = data?.meta?.periodDelta ?? teamVelocity.delta;

  // Loading state - skeleton matching page layout
  if (loading) {
    return <EvolutionSkeleton />;
  }

  // Error state
  if (error) {
    return (
      <div className="min-h-full bg-gray-50 -m-6 p-6 flex items-center justify-center">
        <div className="text-center max-w-md">
          <div className="w-16 h-16 bg-rose-100 rounded-full flex items-center justify-center mx-auto mb-4">
            <span className="text-2xl">⚠️</span>
          </div>
          <h2 className="text-lg font-medium text-slate-800 mb-2">Error loading data</h2>
          <p className="text-sm text-slate-500 mb-4">{error}</p>
          <button
            onClick={() => window.location.reload()}
            className="px-4 py-2 bg-indigo-600 text-white rounded-lg text-sm hover:bg-indigo-700 transition-colors"
          >
            Retry
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-full bg-gray-50 -m-6 p-6 space-y-6">
      {/* Header Standardized */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-light text-slate-800">
            Talent Evolution
          </h1>
          <p className="text-sm text-gray-500 mt-1 capitalize">
            Competency trends and talent retention analysis
          </p>
        </div>

        {/* Time Travel Selector */}
        <div className="relative">
          <button 
            onClick={() => setIsDropdownOpen(!isDropdownOpen)}
            className="flex items-center gap-2 px-4 py-2 bg-white border border-slate-200 rounded-lg shadow-sm text-sm font-medium text-slate-600 hover:bg-slate-50 transition-colors bg-white hover:text-slate-800"
          >
            <Calendar size={16} className="text-slate-500" />
            <span>{selectedOption?.label}</span>
            <ChevronDown size={14} className="text-slate-400" />
          </button>

          {isDropdownOpen && (
            <>
              <div className="fixed inset-0 z-40" onClick={() => setIsDropdownOpen(false)} />
              <div className="absolute right-0 mt-2 w-56 bg-white rounded-xl shadow-xl border border-gray-100 p-2 z-50">
                {timeOptions.map((option) => (
                  <button
                    key={option.id}
                    onClick={() => {
                      setTimeRange(option.id);
                      setIsDropdownOpen(false);
                    }}
                    className={`w-full text-left px-3 py-2 rounded-lg text-sm flex items-center justify-between transition-colors
                      ${timeRange === option.id
                        ? 'bg-primary/10 text-primary font-medium'
                        : 'text-gray-600 hover:bg-gray-50'
                      }
                    `}
                  >
                    <span>{option.label}</span>
                    {timeRange === option.id && <Check size={14} />}
                  </button>
                ))}
              </div>
            </>
          )}
        </div>
      </div>

      {/* Metrics Grid */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
        
        {/* 1. MATURITY INDEX */}
        <StatCard
          title="MATURITY INDEX"
          value={maturityIndex ? maturityIndex.toFixed(1) : "0.0"}
          subtext="vs previous period"
          icon={Activity}
          color="indigo"
          trend={periodDelta}
          helpText="Weighted average by role · Goal: 4.0"
        />

        {/* 2. TOP PERFORMER */}
        <StatCard
          title="TOP GROWTH"
          value={topImprover ? topImprover.nombre : "No data"}
          subtext={topImprover ? "Positive impact on the team" : "No eligible collaborators with positive growth"}
          icon={TrendingUp}
          color="emerald"
          trend={topImprover ? topImprover.delta : null}
          helpText="Highest positive growth among non-new hires with at least two evaluations in this period"
        />

        {/* 3. SUPPORT FOCUS (Constructive approach) - Clickable to Team Matrix */}
        <div
          className="cursor-pointer group"
          onClick={() => navigate('/team-matrix?tab=colaboradores&filter=attention')}
        >
          <StatCard
            title="NEED SUPPORT"
            value={attentionCount > 0 ? `${attentionCount} Cases` : "All Clear"}
            subtext={attentionCount > 0 ? "Evaluated in this period, with critical gaps" : "No performance alerts"}
            icon={LifeBuoy}
            color="amber"
            trend={attentionTrend}
            invertDelta={true}
            deltaDecimals={0}
            helpText={`People with a critical skill (C) below level ${CRITICAL_REQUIRED_LEVEL}. The change compares with the start of the period`}
          />
        </div>
      </div>

      {/* Main Chart Section */}
      <div className="w-full">
        <EvolutionChart data={chartData} meta={data?.meta} onNavigateToEvaluations={() => navigate('/settings?tab=evaluaciones')} />
      </div>

      {/* Detailed List Section */}
      <div className="w-full">
        <EvolutionList collaborators={collaboratorsData} timeRange={timeRange} />
      </div>

    </div>
  );
}
