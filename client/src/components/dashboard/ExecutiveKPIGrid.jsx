import { TrendingUp, AlertTriangle, Star, Shield } from 'lucide-react';
import StatCard from '../common/StatCard';

/**
 * ExecutiveKPIGrid - 4 high-impact KPI cards
 * 
 * Refactored to use generic StatCard component.
 * 
 * 1. Índice de Madurez (General Average)
 * 2. Riesgo de Talento (Critical Gaps)
 * 3. Densidad de Expertos (% level 4-5)
 * 4. Cobertura de Roles (% meeting requirements)
 */

export default function ExecutiveKPIGrid({
  metrics,
  previousMetrics = null,
  sparklineData = {}
}) {
  return (
    <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
      {/* 1. Maturity Index - General Average */}
      <StatCard
        title="Maturity Index"
        value={metrics.teamAverageRaw}
        previousValue={previousMetrics?.teamAverageRaw}
        subtext="Team overall average"
        icon={TrendingUp}
        color="primary"
        sparklineData={sparklineData.maturity}
        helpContent="Average level of the evaluated collaborators, weighted by importance in each role (critical 3, important 2, desirable 1; N/A not counted). Scale: < 2.5 Needs Attention · 2.5–3.5 Competent · >= 3.5 Strength. Goal: 4.0"
      />

      {/* 2. Riesgo de Talento - Critical Gaps */}
      <StatCard
        title="Talent Risk"
        value={metrics.criticalGaps}
        previousValue={previousMetrics?.criticalGaps}
        subtext="Active critical gaps"
        icon={AlertTriangle}
        color="rose"
        invertDelta={true} // Lower is better
        valueDecimals={0} // a count
        deltaDecimals={0}
        suffix=""
        helpContent="Critical skills (C) of each evaluated collaborator's role below the required level (< 3), including critical skills not rated yet. Archived skills do not count. Require immediate action."
      />

      {/* 3. Densidad de Expertos */}
      <StatCard
        title="Expert Density"
        value={metrics.expertDensity || 0}
        previousValue={previousMetrics?.expertDensity}
        subtext="% skills at level 4-5"
        icon={Star}
        color="emerald"
        valueDecimals={0} // already a rounded percentage
        deltaDecimals={0}
        suffix="%"
        helpContent="Percentage of skills evaluated at expert level (4 or more). Indicates the proportion of competencies where the team has advanced mastery."
      />

      {/* 4. Cobertura de Roles */}
      <StatCard
        title="Role Coverage"
        value={metrics.roleCoverage || 0}
        previousValue={previousMetrics?.roleCoverage}
        subtext="% meeting minimum requirements"
        icon={Shield}
        color="primary"
        valueDecimals={0} // already a rounded percentage
        deltaDecimals={0}
        suffix="%"
        helpContent="Percentage of evaluated collaborators meeting all critical requirements of their role profile (level >= 3 in every skill marked C)."
        helpAlign="left"
      />
    </div>
  );
}

