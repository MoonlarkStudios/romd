import classes from './ControllerDiagram.module.css';

// Keep the drawing and the highlight in the same coordinate space. The
// external SVG supplies the outline of the actual button, including rotation.
const drawings = import.meta.glob<string>(
  '../../../../../../reference-data/controls/diagrams/*.svg',
  {
    eager: true,
    query: '?no-inline',
    import: 'default',
  },
);
const diagrams = new Map(
  Object.entries(drawings).map(([path, url]) => [
    path.slice(path.lastIndexOf('/') + 1, -4),
    url,
  ]),
);

interface Props {
  system: string;
  label: string;
  target?: string;
  name?: string;
  editing: boolean;
}

export function ControllerDiagram({ system, label, target, name, editing }: Props) {
  const url = diagrams.get(system);
  if (!url) return null;
  const active = target && `${url}#${target}`;
  const description = `${label} controller${active ? `, ${name} highlighted` : ''}`;
  return (
    <figure
      className={classes.diagram}
      data-editing={editing || undefined}
      data-target={target}
    >
      <svg
        role="img"
        aria-label={description}
        viewBox="0 0 400 220"
      >
        <title>{description}</title>
        <image
          href={url}
          width={400}
          height={220}
        />
        {active && (
          <g
            key={target}
            className={classes.highlight}
          >
            <use
              href={active}
              className={classes.edge}
            />
            <use href={active} />
          </g>
        )}
      </svg>
      <figcaption className="romd-metadata">
        {label}
        {active && <span>{name}</span>}
      </figcaption>
    </figure>
  );
}
