import { ModifierGroupsPanel } from '../../components/resto/setup/ModifierGroupsPanel'
import { ProductAttachmentsPanel } from '../../components/resto/setup/ProductAttachmentsPanel'
import { ReadOnlyNotice } from '../../components/resto/setup/ReadOnlyNotice'
import { RestoSetupLayout } from '../../components/resto/setup/RestoSetupLayout'
import { useCan } from '../../lib/useCan'

/** Tenant-wide menu options. Everyone with setup access can read them; only Owner/Admin can change them. */
export default function SetupMenuPage() {
  const canWrite = useCan('resto:menu:write')
  return (
    <RestoSetupLayout title="Restaurant setup" branchScoped={false}>
      {({ tenantId }) => (
        <div className="space-y-8">
          {!canWrite && (
            <ReadOnlyNotice>
              Menu options such as modifier groups apply to every branch, so only an Owner or Admin can change them. You can see them
              here, and you can still manage your own branch’s tables, stations and product stations.
            </ReadOnlyNotice>
          )}
          <div>
            <h2 className="mb-2 text-base font-bold text-text-primary">Modifier groups</h2>
            <ModifierGroupsPanel tenantId={tenantId} canWrite={canWrite} />
          </div>
          <div>
            <h2 className="mb-2 text-base font-bold text-text-primary">Products</h2>
            <ProductAttachmentsPanel tenantId={tenantId} canWrite={canWrite} />
          </div>
        </div>
      )}
    </RestoSetupLayout>
  )
}
