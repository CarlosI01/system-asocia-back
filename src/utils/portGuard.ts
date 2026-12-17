import { execFileSync } from 'node:child_process'

/**
 * En Windows dos procesos pueden quedar escuchando el mismo puerto TCP si
 * ambos usan SO_REUSEADDR (es lo que ocurre con NoMachine en el 4000). En ese
 * caso `server.listen()` no devuelve EADDRINUSE: el servidor arranca, pero las
 * peticiones las atiende el otro proceso y el cliente recibe un socket cerrado
 * (net::ERR_EMPTY_RESPONSE). Por eso comprobamos el puerto antes de arrancar.
 */
export function assertPortAvailable(port: number): void {
  if (process.platform !== 'win32') return

  let output: string

  try {
    output = execFileSync('netstat', ['-ano'], { encoding: 'utf8' })
  } catch {
    // Si netstat no está disponible dejamos que listen() reporte el error.
    return
  }

  for (const line of output.split(/\r?\n/)) {
    const match = line.match(/^\s*TCP\s+(\S+)\s+(\S+)\s+\S+\s+(\d+)\s*$/i)
    if (!match) continue

    const [, localAddress, remoteAddress, rawPid] = match
    if (!localAddress || !remoteAddress || !rawPid) continue

    const localPort = Number(localAddress.slice(localAddress.lastIndexOf(':') + 1))
    const remotePort = Number(remoteAddress.slice(remoteAddress.lastIndexOf(':') + 1))

    // Puerto remoto 0 => socket en estado LISTENING (independiente del idioma).
    if (localPort !== port || remotePort !== 0) continue

    throw new Error(
      `El puerto TCP ${port} ya está ocupado por el proceso ${rawPid}. ` +
        'Libéralo o cambia PORT en backend/.env (por ejemplo, 4100).',
    )
  }
}
