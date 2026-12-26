import { useDebouncedValue, useMediaQuery } from '@mantine/hooks';
import type { ConsumerPlatformSummary } from '@romd/consumer-api-client';
import { romdMotion } from '@romd/foundation';
import { useLocation } from 'react-router';
import { useCoverPreview } from '../components/discovery/useCoverPreview';
import { usePlatformDetail } from '../hooks/useConsumerLibrary';
import { ConsoleLogo, useAvailableArtwork } from './ConsoleArtwork';
import { ConsoleCard } from './ConsoleCard';
import classes from './Consoles.module.css';

function ConsolePreview({ system }: { system: ConsumerPlatformSummary }) {
  // The row and illustration respond immediately. Only request hardware facts
  // once the player settles on a console, reusing the detail page's query.
  const [settledKey] = useDebouncedValue(system.key, romdMotion.durationMs.screen);
  const { data } = usePlatformDetail(system.key === settledKey ? system.key : undefined);
  const art = useAvailableArtwork(system.consoleArtwork);
  const generation = data?.hardware?.generation;
  const category = data?.hardware?.category;
  return (
    <aside
      className={classes.preview}
      aria-label="Selected console"
    >
      <div
        key={system.key}
        className={classes.scene}
      >
        <div className={classes.showcase}>
          {art.src ? (
            <>
              <img
                className={classes.ambient}
                src={art.src}
                alt=""
              />
              <img
                className={classes.hardware}
                {...art}
                alt=""
                decoding="async"
              />
            </>
          ) : (
            <ConsoleLogo
              icon={system.icon}
              fallback
            />
          )}
        </div>
        <div className={classes.story}>
          <div className={`romd-eyebrow ${classes.era}`}>
            {[
              system.releaseYear,
              system.manufacturer,
            ]
              .filter(Boolean)
              .join(' · ')}
          </div>
          <h2 className="romd-page-heading">{system.name}</h2>
          {data && (
            <div className={classes.more}>
              {(generation != null || category) && (
                <div className={`romd-metadata ${classes.specs}`}>
                  {category && <span>{category}</span>}
                  {generation != null && <span>Generation {generation}</span>}
                </div>
              )}
              {data.description && <p className="romd-body">{data.description}</p>}
            </div>
          )}
        </div>
      </div>
    </aside>
  );
}

export function ConsoleTimeline({ systems }: { systems: ConsumerPlatformSummary[] }) {
  const { key, search } = useLocation();
  const { previewId, events } = useCoverPreview(search, {
    immediateFocus: true,
  });
  const selected = systems.find((system) => system.key === previewId) ?? systems[0];
  const wide = useMediaQuery('(width > 56em)');
  return (
    <section
      aria-label="Console timeline"
      className={classes.timeline}
    >
      <ul
        className={`romd-plain-list ${classes.entries}`}
        {...events}
      >
        {systems.map((system) => (
          <ConsoleCard
            key={system.key}
            system={system}
            variant="timeline"
            selected={selected === system}
            listEntryKey={key}
            listSearch={search}
          />
        ))}
      </ul>
      {wide && <ConsolePreview system={selected} />}
    </section>
  );
}
