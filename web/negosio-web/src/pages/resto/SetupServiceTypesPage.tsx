import { RestoSetupLayout } from '../../components/resto/setup/RestoSetupLayout'
import { ServiceTypesPanel } from '../../components/resto/setup/ServiceTypesPanel'

export default function SetupServiceTypesPage() {
  return (
    <RestoSetupLayout title="Restaurant setup">
      {({ tenantId, branch }) => <ServiceTypesPanel key={branch.id} tenantId={tenantId} branch={branch} />}
    </RestoSetupLayout>
  )
}
