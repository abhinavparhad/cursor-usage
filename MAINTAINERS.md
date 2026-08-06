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
npx ovsx publish cursor-usage-0.6.2.vsix -p "$OVSX_TOKEN"
```

Extension id: `abhinavparhad.cursor-usage`
