import { mkdir, readFile } from 'node:fs/promises'
import { join, dirname } from 'node:path'
import type { PathLike } from 'node:fs'
import { platform } from 'node:os'

import execa, { type ExecaError } from 'execa'
import fetch from 'node-fetch'

import { log, warn } from '../command-helpers.js'
import { temporaryDirectory } from '../temporary-file.js'
import type { DeployEvent } from './status-cb.js'

interface UploadSourceZipOptions {
  sourceDir: string
  uploadUrl: string
  filename: string
  statusCb?: (status: DeployEvent) => void
}

const DEFAULT_IGNORE_PATTERNS = [
  'node_modules/*',
  '.git',
  '.git/*',
  '.git-credentials',
  '.git-credentials.lock',
  '.gitconfig',
  '.gitconfig.lock',
  '.gitcookies',
  '.netlify/*',
  '.next/*',
  'dist/*',
  'build/*',
  '.nuxt/*',
  '.output/*',
  '.vercel/*',
  '__pycache__/*',
  '.venv/*',
  '.env',
  '.DS_Store',
  'Thumbs.db',
  '*.log',
  '.nyc_output/*',
  'coverage/*',
  '.cache/*',
  '.tmp/*',
  '.temp/*',
]

const isExecaError = (error: unknown): error is ExecaError => error instanceof Error && 'command' in error

const createSourceZip = async ({
  sourceDir,
  filename,
  statusCb,
}: {
  sourceDir: string
  filename: string
  statusCb: (status: DeployEvent) => void
}) => {
  // Check for Windows - this feature is not supported on Windows
  if (platform() === 'win32') {
    throw new Error('Source zip upload is not supported on Windows')
  }

  const tmpDir = temporaryDirectory()
  const zipPath = join(tmpDir, filename)

  // Ensure the directory for the zip file exists
  // The filename from the API includes a subdirectory path (e.g., 'workspace-snapshots/source-xxx.zip')
  // While temporaryDirectory() creates a new empty directory, the subdirectory within it doesn't exist
  // so we need to create it before the zip command can write the file
  await mkdir(dirname(zipPath), { recursive: true })

  statusCb({
    type: 'source-zip-upload',
    msg: `Creating source zip...`,
    phase: 'start',
  })

  // Create exclusion list for zip command
  const excludeArgs = DEFAULT_IGNORE_PATTERNS.flatMap((pattern) => ['-x', pattern])

  // Use system zip command to create the archive
  try {
    await execa('zip', ['-r', '-q', zipPath, '.', ...excludeArgs], {
      all: true,
      cwd: sourceDir,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
  } catch (error) {
    const message = isExecaError(error) ? `${error.shortMessage}\n\n${error.all ?? ''}` : 'zip command failed'
    throw new Error(message, { cause: error })
  }

  return zipPath
}

const uploadZipToS3 = async (zipPath: string, uploadUrl: string, statusCb: (status: DeployEvent) => void) => {
  const zipBuffer = await readFile(zipPath)
  const sizeMB = (zipBuffer.length / 1024 / 1024).toFixed(2)

  statusCb({
    type: 'source-zip-upload',
    msg: `Uploading source zip (${sizeMB} MB)...`,
    phase: 'progress',
  })

  const response = await fetch(uploadUrl, {
    method: 'PUT',
    body: zipBuffer,
    headers: {
      'Content-Type': 'application/zip',
      'Content-Length': zipBuffer.length.toString(),
    },
  })

  if (!response.ok) {
    throw new Error(`Failed to upload zip: ${response.statusText}`)
  }
}

export const uploadSourceZip = async ({
  sourceDir,
  uploadUrl,
  filename,
  statusCb = () => {},
}: UploadSourceZipOptions): Promise<{ sourceZipFileName: string }> => {
  let zipPath: PathLike | undefined

  try {
    // Create zip from source directory
    try {
      zipPath = await createSourceZip({ sourceDir, filename, statusCb })
    } catch (error) {
      const errorMsg = error instanceof Error ? error.message : String(error)
      statusCb({
        type: 'source-zip-upload',
        msg: `Failed to create source zip: ${errorMsg}`,
        phase: 'error',
      })
      warn(`Failed to create source zip: ${errorMsg}`)
      throw error
    }

    let sourceZipFileName: string

    // Upload to S3
    try {
      await uploadZipToS3(zipPath, uploadUrl, statusCb)
      sourceZipFileName = filename
    } catch (error) {
      const errorMsg = error instanceof Error ? error.message : String(error)
      statusCb({
        type: 'source-zip-upload',
        msg: `Failed to upload source zip: ${errorMsg}`,
        phase: 'error',
      })
      warn(`Failed to upload source zip: ${errorMsg}`)
      throw error
    }

    statusCb({
      type: 'source-zip-upload',
      msg: `Source zip uploaded successfully`,
      phase: 'stop',
    })

    log(`✔ Source code uploaded`)

    return { sourceZipFileName }
  } finally {
    // Clean up temporary zip file
    if (zipPath) {
      try {
        await (await import('node:fs/promises')).unlink(zipPath)
      } catch {
        // Ignore cleanup errors
      }
    }
  }
}
