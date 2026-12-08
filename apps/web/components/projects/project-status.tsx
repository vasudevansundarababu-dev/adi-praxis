import type { ProjectStatus } from '@praxis/shared';

const LABELS: Record<ProjectStatus, string> = {
  DRAFT: 'Draft',
  ACTIVE: 'Active',
  READY_FOR_STAFFING: 'Ready for staffing',
  STAFFING: 'Staffing',
  STAFFED: 'Staffed',
  IN_PROGRESS: 'In progress',
  PAUSED: 'Paused',
  COMPLETED: 'Completed',
  CANCELLED: 'Cancelled',
  ARCHIVED: 'Archived',
};

export const projectStatusLabel = (s: ProjectStatus) => LABELS[s];

export function ProjectStatusBadge({ status }: { status: ProjectStatus }) {
  const tone: Record<ProjectStatus, string> = { DRAFT: '', ACTIVE: 'pill-success', READY_FOR_STAFFING: 'pill-info', STAFFING: 'pill-warning', STAFFED: 'pill-brand', IN_PROGRESS: 'pill-info', PAUSED: 'pill-warning', COMPLETED: 'pill-success', CANCELLED: '', ARCHIVED: '' };
  return <span className={`pill ${tone[status]}`}>{LABELS[status]}</span>;
}

/** D-161: marks a test project (rehearsals and checks); its exports are marked as test. */
export function TestProjectBadge() {
  return (
    <span className="pill pill-warning" data-test-project title="Test project: its exports are marked as test">
      Test
    </span>
  );
}
