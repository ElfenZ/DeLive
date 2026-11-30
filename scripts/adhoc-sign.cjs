// electron-builder afterSign 钩子：未配置开发者证书时，对 macOS 的 .app 做 ad-hoc 签名。
// Apple Silicon 要求应用至少带一个有效签名；没有签名或签名被改动后失效，会提示“已损坏，无法打开”。
// ad-hoc 签名不能替代 Apple 公证，首次打开仍需用户在“隐私与安全性”中允许。
const { execFileSync } = require('child_process')
const path = require('path')

exports.default = async function adhocSign(context) {
  if (context.electronPlatformName !== 'darwin') return

  const appPath = path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`)
  console.log(`  • ad-hoc signing  app=${appPath}`)
  execFileSync('codesign', ['--force', '--deep', '--sign', '-', appPath], { stdio: 'inherit' })
  execFileSync('codesign', ['--verify', '--deep', '--strict', '--verbose=2', appPath], { stdio: 'inherit' })
}
