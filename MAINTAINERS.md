# Maintainers

## Local build / VSIX

```bash
npm install
npm test
npm run package
```

## Publish to Open VSX (Cursor marketplace)

1. Sign [Publisher Agreement](https://open-vsx.org/user-settings/profile) (Eclipse account linked to same GitHub).
2. Token: https://open-vsx.org/user-settings/tokens  
3. Publish:

```bash
export OVSX_TOKEN=...
npx ovsx create-namespace abhinavparhad -p "$OVSX_TOKEN"   # once
npm run package
npx ovsx publish cursor-usage-$npm_package_version.vsix -p "$OVSX_TOKEN"
```

Extension id: `abhinavparhad.cursor-usage`

Open VSX: https://open-vsx.org/extension/abhinavparhad/cursor-usage
