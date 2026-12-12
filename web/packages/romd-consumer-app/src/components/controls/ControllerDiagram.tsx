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
  live?: {
    keys: string[];
    names: string[];
    stick?: {
      x: number;
      y: number;
    };
  };
}

export function ControllerDiagram({ system, label, target, name, editing, live }: Props) {
  const url = diagrams.get(system);
  if (!url) return null;
  const keys =
    live?.keys ??
    (target
      ? [
          target,
        ]
      : []);
  const highlighted = live?.names.join(', ') ?? name;
  const description = `${label} controller${keys.length ? `, ${highlighted} highlighted` : ''}`;
  const stick = live?.stick;
  return (
    <figure
      className={classes.diagram}
      data-editing={editing || undefined}
      data-target={keys.length ? keys.join(' ') : undefined}
      data-live={!!live || undefined}
    >
      <div
        className={classes.drawing}
        role="img"
        aria-label={description}
      >
        <img
          src={url}
          alt=""
        />
        <svg
          viewBox="0 0 400 220"
          aria-hidden="true"
        >
          {stick && (
            <g>
              <use href={`${url}#stickGate`} />
              <use
                href={`${url}#stickCap`}
                transform={`translate(${stick.x * 6} ${stick.y * 6})`}
              />
            </g>
          )}
          {keys.map((key) => (
            <g
              key={key}
              className={classes.highlight}
            >
              <use
                href={`${url}#${key}`}
                className={classes.edge}
              />
              <use href={`${url}#${key}`} />
            </g>
          ))}
        </svg>
      </div>
      <figcaption className="romd-metadata">
        {label}
        {target && <span>{name}</span>}
      </figcaption>
    </figure>
  );
}
