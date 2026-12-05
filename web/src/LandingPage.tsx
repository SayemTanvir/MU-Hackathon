import { TwoleafLogo } from './Icons'
import { CONSOLE_HREF, WORKFLOW_ID } from './entry.js'
import { stagger } from './story-helpers'
import './landing.css'

const workflow = [
  {
    title: 'Measure the impact',
    description: 'See which payment routes are failing and how quickly they burn the error budget.',
  },
  {
    title: 'Trace the cause',
    description: 'Connect the failure to a specific change using metrics, logs, and traces.',
  },
  {
    title: 'Verify the recovery',
    description: 'Apply an approved fix, then check whether customer traffic actually recovered.',
  },
]

export default function LandingPage() {
  return (
    <div className="landing">
      <header className="landing-header">
        <div className="landing-frame landing-nav">
          <a href="./" className="landing-brand" aria-label="TWOLEAF home">
            <TwoleafLogo className="landing-brand-mark" />
            <span>TWOLEAF</span>
          </a>
          <nav aria-label="Landing page">
            <a className="landing-nav-console" href={CONSOLE_HREF}>
              Open console <span aria-hidden="true">↗</span>
            </a>
          </nav>
        </div>
      </header>

      <main>
        <section className="landing-masthead" aria-labelledby="landing-title">
          <div className="landing-photo">
            <img
              src="/brand/tea-garden.webp"
              srcSet="/brand/tea-garden-small.webp 724w, /brand/tea-garden.webp 1448w"
              sizes="100vw"
              width={1448}
              height={1086}
              fetchPriority="high"
              alt="Curving rows of tea bushes on a Bangladeshi hillside at sunrise"
            />
          </div>
          <div className="landing-frame landing-hero">
            <div className="landing-intro">
              <p className="landing-kicker landing-reveal">CHA-BAGAN OPS AI</p>
              <h1 id="landing-title" className="landing-reveal">
                <span>Find the cause.</span>
                <span className="landing-accent">Fix what’s safe.</span>
              </h1>
              <p className="landing-lead landing-reveal">
                An incident console for payment teams. Follow a failure from the first customer impact
                to the exact change behind it, then verify recovery.
              </p>
              <div className="landing-actions landing-reveal">
                <a className="landing-primary" href={CONSOLE_HREF}>
                  Open incident console <span aria-hidden="true">↗</span>
                </a>
              </div>
            </div>
            <section className="landing-workflow" id={WORKFLOW_ID} aria-labelledby="landing-workflow-title">
              <h2 id="landing-workflow-title">From alert to recovery</h2>
              <ol>
                {workflow.map(({ title, description }, index) => (
                  <li key={title} style={stagger(index)}>
                    <h3>{title}</h3>
                    <p>{description}</p>
                  </li>
                ))}
              </ol>
            </section>
          </div>
        </section>
      </main>
    </div>
  )
}
