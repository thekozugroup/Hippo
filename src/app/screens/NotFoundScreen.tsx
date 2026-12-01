import { House } from 'lucide-react'
import { LinkButton } from '../../ui/index.ts'
import { AppScreen } from '../layout/AppScreen.tsx'
import { ScreenMessage } from '../layout/ScreenMessage.tsx'

export function NotFoundScreen() {
  return (
    <AppScreen title="Page not found" back="#/" backLabel="Back to home">
      <ScreenMessage
        actions={
          <LinkButton href="#/" variant="primary" icon={<House />}>
            Go home
          </LinkButton>
        }
      >
        <p>The link may be incomplete. Ask the sender for it again.</p>
      </ScreenMessage>
    </AppScreen>
  )
}
