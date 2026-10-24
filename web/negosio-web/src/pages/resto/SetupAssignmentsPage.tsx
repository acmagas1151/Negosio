import { RestoSetupLayout } from '../../components/resto/setup/RestoSetupLayout'
import { StationAssignmentPanel } from '../../components/resto/setup/StationAssignmentPanel'

export default function SetupAssignmentsPage() {
  return (
    <RestoSetupLayout title="Restaurant setup">
      {({ tenantId, branch }) => <StationAssignmentPanel key={branch.id} tenantId={tenantId} branchId={branch.id} />}
    </RestoSetupLayout>
  )
}
