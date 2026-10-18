import { useState } from 'react'
import { UtensilsCrossed } from 'lucide-react'
import { DashboardLayout } from '../../components/layout/DashboardLayout'
import { Badge, Button, EmptyState, Modal, TextField } from '../../components/ui'
import { RestoThemeScope } from '../../theme/ThemeScope'

/**
 * Placeholder landing for the Resto UI. The real screens arrive in later M7 stages, so there is intentionally no
 * navigation entry yet. The shared dashboard chrome (sidebar/header) stays on the default theme; only the page body is
 * inside the Resto theme scope. The theme preview exists only in development, to check the scoped tokens by eye.
 */
export default function RestoHomePage() {
  const [modalOpen, setModalOpen] = useState(false)

  return (
    <DashboardLayout title="Restaurant">
      <RestoThemeScope>
        <EmptyState
          icon={UtensilsCrossed}
          title="Restaurant tools are being set up"
          description="Setup, ordering and the kitchen display arrive in the next stages."
        />

        {import.meta.env.DEV && (
          <section
            className="mt-6 space-y-3 rounded-xl border border-border bg-surface p-4"
            aria-label="Theme preview (development only)"
          >
            <h2 className="text-sm font-bold">Theme preview (development only)</h2>
            <div className="flex flex-wrap items-center gap-2">
              <Button>Primary</Button>
              <Button variant="secondary">Secondary</Button>
              <Button variant="destructive">Destructive</Button>
              <Badge tone="brand">Brand</Badge>
              <Badge tone="success">Success</Badge>
              <Badge tone="warning">Warning</Badge>
            </div>
            <TextField label="Focus ring check" name="focus-check" />
            <Button variant="secondary" onClick={() => setModalOpen(true)}>
              Open modal preview
            </Button>
            <Modal
              open={modalOpen}
              onClose={() => setModalOpen(false)}
              title="Modal preview"
              footer={<Button onClick={() => setModalOpen(false)}>Done</Button>}
            >
              <p>This dialog is portaled to the page body but must still use the Resto theme.</p>
              <div className="mt-3">
                <TextField label="Field inside the modal" name="modal-field" />
              </div>
            </Modal>
          </section>
        )}
      </RestoThemeScope>
    </DashboardLayout>
  )
}
