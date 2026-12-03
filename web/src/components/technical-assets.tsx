export interface TechnicalAsset {
  name: string;
  role: string;
  reference?: string;
}

/**
 * Compact, page-specific lineage for the Notifications → execution history capture path.
 *
 * Collapsed to one row that names the Genesys Cloud assets, so provenance stays visible on every
 * page without competing with the data. Server-rendered, so it adds no client JavaScript.
 */
export function TechnicalAssets({
  summary,
  assets,
}: {
  summary: string;
  assets: readonly TechnicalAsset[];
}) {
  return (
    <details className="technical-assets">
      <summary>
        <span className="technical-assets-label">Genesys Cloud assets</span>
        <span className="technical-assets-names">
          {assets.map((asset) => asset.name).join(' · ')}
        </span>
        <span className="technical-assets-toggle" aria-hidden="true" />
      </summary>
      <p>{summary}</p>
      <div
        className="technical-asset-list"
        style={
          {
            '--asset-columns': assets.length <= 4 ? assets.length : Math.ceil(assets.length / 2),
          } as React.CSSProperties
        }
      >
        {assets.map((asset, index) => (
          <dl className="technical-asset" key={`${asset.name}-${asset.reference ?? index}`}>
            <dt>{asset.name}</dt>
            <dd>{asset.role}</dd>
            {asset.reference ? (
              <dd className="technical-reference">
                <code>{asset.reference}</code>
              </dd>
            ) : null}
          </dl>
        ))}
      </div>
    </details>
  );
}
