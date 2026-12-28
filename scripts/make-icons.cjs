// Makes every app icon from design/logo.png. Run after changing the logo:  npm run icons
const { app, BrowserWindow } = require('electron')
const { readFileSync, writeFileSync } = require('node:fs')
const { join } = require('node:path')

const root = join(__dirname, '..')
const SIZES = [16, 20, 24, 32, 40, 48, 64, 128, 256, 512, 1024]

// Runs in the page. Trims the empty border, then centres the logo on a light rounded tile, because its
// navy half would disappear on a dark taskbar.
async function draw(url, sizes) {
  const image = new Image()
  image.src = url
  await image.decode()
  const canvas = (w, h) => Object.assign(document.createElement('canvas'), { width: w, height: h })
  const full = canvas(image.width, image.height)
  const pen = full.getContext('2d')
  pen.drawImage(image, 0, 0)
  const { data } = pen.getImageData(0, 0, full.width, full.height)
  let [left, top, right, bottom] = [full.width, full.height, 0, 0]
  for (let i = 3; i < data.length; i += 4) {
    if (data[i] < 9) continue
    const x = ((i - 3) / 4) % full.width
    const y = Math.floor((i - 3) / 4 / full.width)
    left = Math.min(left, x)
    right = Math.max(right, x + 1)
    top = Math.min(top, y)
    bottom = Math.max(bottom, y + 1)
  }
  const [w, h] = [right - left, bottom - top]
  const make = (size, tile) => {
    const c = canvas(size, size)
    const g = c.getContext('2d')
    g.imageSmoothingQuality = 'high'
    if (tile) {
      g.fillStyle = '#f7f9fb'
      g.beginPath()
      g.roundRect(0, 0, size, size, size * 0.22)
      g.fill()
    }
    // Small icons get a thinner margin so that the shape stays readable.
    const scale = (size * (tile ? (size <= 32 ? 0.86 : 0.76) : 1)) / Math.max(w, h)
    g.drawImage(full, left, top, w, h, (size - w * scale) / 2, (size - h * scale) / 2, w * scale, h * scale)
    return c
  }
  const icons = Object.fromEntries(sizes.map((s) => [s, make(s, true).toDataURL('image/png').split(',')[1]]))

  const sheet = canvas(760, 330)
  const g = sheet.getContext('2d')
  ;['#1c1c1c', '#f3f3f3'].forEach((colour, row) => {
    g.fillStyle = colour
    g.fillRect(0, row * 165, 760, 165)
    let x = 20
    for (const tile of [false, true]) {
      for (const size of [16, 24, 32, 48, 128]) {
        g.drawImage(make(size, tile), x, row * 165 + (165 - size) / 2)
        x += size + 22
      }
      x += 20
    }
  })
  return { icons, sheet: sheet.toDataURL('image/png').split(',')[1] }
}

app.whenReady().then(async () => {
  const window = new BrowserWindow({ show: false })
  await window.loadURL('about:blank')
  const url = `data:image/png;base64,${readFileSync(join(root, 'design', 'logo.png'), 'base64')}`
  const result = await window.webContents.executeJavaScript(`(${draw})(${JSON.stringify(url)}, ${JSON.stringify(SIZES)})`)
  const png = Object.fromEntries(Object.entries(result.icons).map(([s, data]) => [s, Buffer.from(data, 'base64')]))

  // Windows: a directory of PNG images.
  const inIco = SIZES.filter((s) => s <= 256)
  const head = Buffer.alloc(6 + 16 * inIco.length)
  head.writeUInt16LE(1, 2)
  head.writeUInt16LE(inIco.length, 4)
  let offset = head.length
  inIco.forEach((s, i) => {
    const at = 6 + 16 * i
    head[at] = head[at + 1] = s % 256 // 0 stands for 256
    head.writeUInt16LE(1, at + 4)
    head.writeUInt16LE(32, at + 6)
    head.writeUInt32LE(png[s].length, at + 8)
    head.writeUInt32LE(offset, at + 12)
    offset += png[s].length
  })
  writeFileSync(join(root, 'build', 'icon.ico'), Buffer.concat([head, ...inIco.map((s) => png[s])]))

  // Mac: a list of tagged PNG images.
  const tags = { ic11: 32, ic12: 64, ic07: 128, ic13: 256, ic08: 256, ic14: 512, ic09: 512, ic10: 1024 }
  const chunk = (tag, body) => {
    const length = Buffer.alloc(4)
    length.writeUInt32BE(body.length + 8)
    return Buffer.concat([Buffer.from(tag), length, body])
  }
  const chunks = Object.entries(tags).map(([tag, s]) => chunk(tag, png[s]))
  writeFileSync(join(root, 'build', 'icon.icns'), chunk('icns', Buffer.concat(chunks)))

  // Linux, and anything else.
  writeFileSync(join(root, 'build', 'icon.png'), png[512])
  if (process.argv.includes('--preview')) writeFileSync(process.argv.at(-1), Buffer.from(result.sheet, 'base64'))
  app.quit()
})
