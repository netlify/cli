import { existsSync } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { join, sep } from 'node:path'
import { pathToFileURL } from 'node:url'

import { describe, expect, it, beforeEach, type TestContext } from 'vitest'
import js from 'dedent'
import stripAnsi from 'strip-ansi'

import { withMockApi } from '../../utils/mock-api.js'
import { withSiteBuilder } from '../../utils/site-builder.js'
import { answerWithValue, CONFIRM, DOWN, handleQuestions } from '../../utils/handle-questions.js'
import { createMock } from '../../utils/mock-execa.js'
import execa from 'execa'
import { cliPath } from '../../utils/cli-path.js'

describe.concurrent('clone command', () => {
  let execaMock: Awaited<ReturnType<typeof createMock>>[0]

  beforeEach(async () => {
    ;[execaMock] = await createMock(js`
      module.exports = function execa(command, args) {
        // Mock git clone command
        if (command === 'git' && args[0] === 'clone') {
          const targetDir = args[2]
          return require('fs/promises').mkdir(targetDir, { recursive: true })
            .then(() => {
              const stdout = 'Mocked git clone received: ' + command + ' ' + args.join(' ')
              console.log(stdout)
              return { stdout, stderr: '' }
            })
        }
        // For any other command, use the real execa
        // Normalize paths for Windows
        const realExeca = require('${require.resolve('execa').split(sep).join('/')}')
        // execa's APi is... really weird
        const result = Promise.resolve(realExeca(command, args))
        result.unref = () => {}
        return result
      }
    `)
  })

  const SITE_INFO_FIXTURE = {
    id: 'site_id',
    name: 'test-site',
    account_slug: 'test-account',
    ssl_url: 'https://test-site.netlify.app',
    admin_url: 'https://app.netlify.com/projects/test-site',
    build_settings: {
      repo_url: 'https://github.com/vibecoder/my-unicorn',
    },
  }
  const API_ROUTES_FIXTURE = [
    {
      path: 'sites',
      response: [SITE_INFO_FIXTURE],
    },
    {
      path: 'sites/site_id',
      response: SITE_INFO_FIXTURE,
    },
    {
      path: 'accounts',
      response: [{ slug: SITE_INFO_FIXTURE.account_slug }],
    },
  ]

  // TODO(serhalp): There is no established pattern across this entire codebase for running commands
  // without authentication, and I can't seem to get it to work.
  it.todo('prints an error and exits if not authenticated')

  it("clones a repo and links it to the one project connected to that repo's HTTPS URL", async (t) => {
    const routes = [...API_ROUTES_FIXTURE]
    const questions = [
      {
        question: 'Where should we clone the repository?',
        answer: CONFIRM,
      },
    ]

    await withSiteBuilder(t, async (builder) => {
      await builder.build()

      await withMockApi(
        routes,
        async ({ apiUrl }) => {
          const childProcess = execa(cliPath, ['clone', 'git@github.com:vibecoder/my-unicorn.git'], {
            cwd: builder.directory,
            env: {
              NETLIFY_API_URL: apiUrl,
              NETLIFY_AUTH_TOKEN: 'fake-token',
              ...execaMock,
            },
          })

          handleQuestions(childProcess, questions)
          const { stdout, stderr } = await childProcess

          // Honestly, I have no idea why these two are in stderr, but it's specific to
          // the integration test setup so we'll just live with it for now.
          expect(stripAnsi(stderr)).toContain('✔ Cloned repository to ./my-unicorn')
          expect(stripAnsi(stderr)).toContain('✔ Found 1 project connected to https://github.com/vibecoder/my-unicorn')

          expect(stdout).toContain('Mocked git clone received: git clone git@github.com:vibecoder/my-unicorn.git')

          expect(stripAnsi(stdout)).toContain(`✔ Linked to test-site

✔ Your project is ready to go!
→ Next, enter your project directory using cd ./my-unicorn

→ You can now run other netlify CLI commands in this directory
→ To build and deploy your project: netlify deploy
→ To see all available commands: netlify help
`)

          // Verify the site is properly linked
          const { stdout: linkOutput } = await execa(cliPath, ['link'], {
            cwd: `${builder.directory}/my-unicorn`,
            env: {
              NETLIFY_API_URL: apiUrl,
              NETLIFY_AUTH_TOKEN: 'fake-token',
              ...execaMock,
            },
            reject: false,
          })
          expect(stripAnsi(linkOutput)).toContain(`Project already linked to "test-site"
Admin url: https://app.netlify.com/projects/test-site

To unlink this project, run: netlify unlink`)
        },
        true,
      )
    })
  })

  it('clones into the provided `[targetDir]` if arg is provided', async (t) => {
    const routes = [...API_ROUTES_FIXTURE]
    const questions: never[] = [] // no interactive prompts at all

    await withSiteBuilder(t, async (builder) => {
      await builder.build()

      await withMockApi(
        routes,
        async ({ apiUrl }) => {
          const childProcess = execa(cliPath, ['clone', 'git@github.com:vibecoder/my-unicorn.git', './younicorn'], {
            cwd: builder.directory,
            env: {
              NETLIFY_API_URL: apiUrl,
              NETLIFY_AUTH_TOKEN: 'fake-token',
              ...execaMock,
            },
            reject: false,
          })

          handleQuestions(childProcess, questions)
          const { stdout, stderr } = await childProcess

          // Honestly, I have no idea why these two are in stderr, but it's specific to
          // the integration test setup so we'll just live with it for now.
          expect(stripAnsi(stderr)).toContain('✔ Cloned repository to ./younicorn')
          expect(stripAnsi(stderr)).toContain('✔ Found 1 project connected to https://github.com/vibecoder/my-unicorn')

          expect(stdout).toContain(
            'Mocked git clone received: git clone git@github.com:vibecoder/my-unicorn.git ./younicorn',
          )

          expect(stripAnsi(stdout)).toContain(`✔ Linked to test-site

✔ Your project is ready to go!
→ Next, enter your project directory using cd ./younicorn`)

          // Verify the site is properly linked
          const { stdout: linkOutput } = await execa(cliPath, ['link'], {
            cwd: `${builder.directory}/younicorn`,
            env: {
              NETLIFY_API_URL: apiUrl,
              NETLIFY_AUTH_TOKEN: 'fake-token',
              ...execaMock,
            },
          })
          expect(linkOutput).toContain('Project already linked to "test-site"')
        },
        true,
      )
    })
  })

  it('clones into the entered target dir if user enters one when prompted', async (t) => {
    const routes = [...API_ROUTES_FIXTURE]
    const questions = [
      {
        question: 'Where should we clone the repository?',
        answer: answerWithValue('younicorn'),
      },
    ]

    await withSiteBuilder(t, async (builder) => {
      await builder.build()

      await withMockApi(
        routes,
        async ({ apiUrl }) => {
          const childProcess = execa(cliPath, ['clone', 'git@github.com:vibecoder/my-unicorn.git'], {
            cwd: builder.directory,
            env: {
              NETLIFY_API_URL: apiUrl,
              NETLIFY_AUTH_TOKEN: 'fake-token',
              ...execaMock,
            },
          })

          handleQuestions(childProcess, questions)
          const { stdout, stderr } = await childProcess

          // Honestly, I have no idea why these two are in stderr, but it's specific to
          // the integration test setup so we'll just live with it for now.
          expect(stripAnsi(stderr)).toContain('✔ Cloned repository to younicorn')
          expect(stripAnsi(stderr)).toContain('✔ Found 1 project connected to https://github.com/vibecoder/my-unicorn')

          expect(stdout).toContain('Mocked git clone received: git clone git@github.com:vibecoder/my-unicorn.git')

          expect(stripAnsi(stdout)).toContain(`✔ Linked to test-site

✔ Your project is ready to go!
→ Next, enter your project directory using cd younicorn

→ You can now run other netlify CLI commands in this directory
→ To build and deploy your project: netlify deploy
→ To see all available commands: netlify help
`)

          // Verify the site is properly linked
          const { stdout: linkOutput } = await execa(cliPath, ['link'], {
            cwd: `${builder.directory}/younicorn`,
            env: {
              NETLIFY_API_URL: apiUrl,
              NETLIFY_AUTH_TOKEN: 'fake-token',
              ...execaMock,
            },
            reject: false,
          })
          expect(stripAnsi(linkOutput)).toContain(`Project already linked to "test-site"
Admin url: https://app.netlify.com/projects/test-site

To unlink this project, run: netlify unlink`)
        },
        true,
      )
    })
  })

  it('links to project with given `--id` when provided', async (t) => {
    const otherSiteInfo = {
      id: 'other-site-id',
      name: 'other-site',
      account_slug: 'other-account',
      ssl_url: 'https://other-site.netlify.app',
      admin_url: 'https://app.netlify.com/projects/other-site',
      build_settings: {
        repo_url: 'https://github.com/vibecoder/my-unicorn',
      },
    }
    const routes = [
      {
        path: 'sites',
        response: [otherSiteInfo, SITE_INFO_FIXTURE],
      },
      {
        path: 'sites/site_id',
        response: SITE_INFO_FIXTURE,
      },
      {
        path: 'accounts',
        response: [{ slug: SITE_INFO_FIXTURE.account_slug }, { slug: otherSiteInfo.account_slug }],
      },
    ]
    const questions = [
      {
        question: 'Where should we clone the repository?',
        answer: CONFIRM,
      },
    ]

    await withSiteBuilder(t, async (builder) => {
      await builder.build()

      await withMockApi(
        routes,
        async ({ apiUrl }) => {
          const childProcess = execa(cliPath, ['clone', '--id', 'site_id', 'git@github.com:vibecoder/my-unicorn.git'], {
            cwd: builder.directory,
            env: {
              NETLIFY_API_URL: apiUrl,
              NETLIFY_AUTH_TOKEN: 'fake-token',
              ...execaMock,
            },
          })

          handleQuestions(childProcess, questions)
          const { stdout } = await childProcess

          expect(stripAnsi(stdout)).toContain(`✔ Linked to test-site`)
        },
        true,
      )
    })
  })

  it('links to project with given `--name` when provided', async (t) => {
    const otherSiteInfo = {
      id: 'other-site-id',
      name: 'other-site',
      account_slug: 'other-account',
      ssl_url: 'https://other-site.netlify.app',
      admin_url: 'https://app.netlify.com/projects/other-site',
      build_settings: {
        repo_url: 'https://github.com/vibecoder/my-unicorn',
      },
    }
    const routes = [
      {
        path: 'sites',
        response: [otherSiteInfo, SITE_INFO_FIXTURE],
      },
      {
        path: 'sites/site_id',
        response: SITE_INFO_FIXTURE,
      },
      {
        path: 'accounts',
        response: [{ slug: SITE_INFO_FIXTURE.account_slug }, { slug: otherSiteInfo.account_slug }],
      },
    ]
    const questions = [
      {
        question: 'Where should we clone the repository?',
        answer: CONFIRM,
      },
    ]

    await withSiteBuilder(t, async (builder) => {
      await builder.build()

      await withMockApi(
        routes,
        async ({ apiUrl }) => {
          const childProcess = execa(
            cliPath,
            ['clone', '--name', 'test-site', 'git@github.com:vibecoder/my-unicorn.git'],
            {
              cwd: builder.directory,
              env: {
                NETLIFY_API_URL: apiUrl,
                NETLIFY_AUTH_TOKEN: 'fake-token',
                ...execaMock,
              },
            },
          )

          handleQuestions(childProcess, questions)
          const { stdout } = await childProcess

          expect(stripAnsi(stdout)).toContain(`✔ Linked to test-site`)
        },
        true,
      )
    })
  })

  it('prompts user when multiple projects match git repo HTTPS URL', async (t) => {
    const otherSiteInfo = {
      id: 'other-site-id',
      name: 'other-site',
      account_slug: 'other-account',
      ssl_url: 'https://other-site.netlify.app',
      admin_url: 'https://app.netlify.com/projects/other-site',
      build_settings: {
        repo_url: 'https://github.com/vibecoder/my-unicorn',
      },
    }
    const routes = [
      {
        path: 'sites',
        response: [otherSiteInfo, SITE_INFO_FIXTURE],
      },
      {
        path: 'sites/site_id',
        response: SITE_INFO_FIXTURE,
      },
      {
        path: 'accounts',
        response: [{ slug: SITE_INFO_FIXTURE.account_slug }, { slug: otherSiteInfo.account_slug }],
      },
    ]
    const questions = [
      {
        question: 'Where should we clone the repository?',
        answer: CONFIRM,
      },
      { question: 'Which project do you want to link?', answer: answerWithValue(DOWN) },
    ]

    await withSiteBuilder(t, async (builder) => {
      await builder.build()

      await withMockApi(
        routes,
        async ({ apiUrl }) => {
          const childProcess = execa(cliPath, ['clone', 'git@github.com:vibecoder/my-unicorn.git'], {
            cwd: builder.directory,
            env: {
              NETLIFY_API_URL: apiUrl,
              NETLIFY_AUTH_TOKEN: 'fake-token',
              TESTING_PROMPTS: 'true',
              ...execaMock,
            },
          })

          handleQuestions(childProcess, questions)
          const { stdout } = await childProcess

          expect(stripAnsi(stdout)).toContain(`✔ Linked to test-site`)
        },
        true,
      )
    })
  })

  it('prints an error and exits when no project is connected to the git repo HTTPS URL', async (t) => {
    const otherSiteInfo = {
      id: 'other-site-id',
      name: 'other-site',
      account_slug: 'other-account',
      ssl_url: 'https://other-site.netlify.app',
      admin_url: 'https://app.netlify.com/projects/other-site',
      build_settings: {
        repo_url: 'https://github.com/vibecoderking/my-failure',
      },
    }
    const routes = [
      {
        path: 'sites',
        response: [otherSiteInfo],
      },
      {
        path: 'accounts',
        response: [{ slug: otherSiteInfo.account_slug }],
      },
    ]
    const questions = [
      {
        question: 'Where should we clone the repository?',
        answer: CONFIRM,
      },
    ]

    await withSiteBuilder(t, async (builder) => {
      await builder.build()

      await withMockApi(
        routes,
        async ({ apiUrl }) => {
          const childProcess = execa(cliPath, ['clone', 'git@github.com:vibecoder/my-unicorn.git'], {
            cwd: builder.directory,
            env: {
              NETLIFY_API_URL: apiUrl,
              NETLIFY_AUTH_TOKEN: 'fake-token',
              ...execaMock,
            },
            reject: false,
          })

          handleQuestions(childProcess, questions)
          const { stdout } = await childProcess

          expect(stripAnsi(stdout)).toContain(`No matching project found

No project found with the remote https://github.com/vibecoder/my-unicorn.

Double check you are in the correct working directory and a remote origin repo is configured.

Run git remote -v to see a list of your git remotes.`)
        },
        true,
      )
    })
  })

  it('prints an error and exits given an invalid git repo specifier', async (t) => {
    const routes = [
      {
        path: 'sites',
        response: [],
      },
      {
        path: 'accounts',
        response: [],
      },
    ]
    const questions = [
      {
        question: 'Where should we clone the repository?',
        answer: CONFIRM,
      },
    ]

    await withSiteBuilder(t, async (builder) => {
      await builder.build()

      await withMockApi(
        routes,
        async ({ apiUrl }) => {
          const childProcess = execa(cliPath, ['clone', 'git@github.com:vibecoder'], {
            cwd: builder.directory,
            env: {
              NETLIFY_API_URL: apiUrl,
              NETLIFY_AUTH_TOKEN: 'fake-token',
              ...execaMock,
            },
            reject: false,
          })

          handleQuestions(childProcess, questions)
          const { stderr } = await childProcess

          expect(stderr).toContain('Invalid repository URL: git@github.com:vibecoder')
        },
        true,
      )
    })
  })

  describe('--ref', () => {
    interface CloneResult {
      exitCode: number
      stdout: string
      stderr: string
      branch: string
      isLinked: boolean
    }

    const git = (cwd: string, ...args: string[]) =>
      execa('git', args, {
        cwd,
        env: {
          GIT_CONFIG_GLOBAL: '/dev/null',
          GIT_CONFIG_NOSYSTEM: '1',
          GIT_AUTHOR_NAME: 'Test',
          GIT_AUTHOR_EMAIL: 'test@example.com',
          GIT_COMMITTER_NAME: 'Test',
          GIT_COMMITTER_EMAIL: 'test@example.com',
        },
      })

    const runClone = async (t: TestContext, repo: string, extraArgs: string[]): Promise<CloneResult> => {
      let cloneResult: CloneResult | undefined

      await withSiteBuilder(t, async (builder) => {
        await builder.build()

        const remoteDir = join(builder.directory, 'remote')
        const workDir = join(builder.directory, 'work')
        await mkdir(remoteDir)
        await mkdir(workDir)
        await git(remoteDir, 'init', '-b', 'main')
        await git(remoteDir, 'commit', '--allow-empty', '-m', 'first')
        await git(remoteDir, 'branch', 'my-branch')

        const [loggingExecaMock, cleanup] = await createMock(js`
          const realExeca = require('${require.resolve('execa').split(sep).join('/')}')
          module.exports = function execa(command, args, options) {
            if (command === 'git') console.log('[git] ' + args.join(' '))
            return realExeca(command, args, options)
          }
        `)

        await withMockApi(
          API_ROUTES_FIXTURE,
          async ({ apiUrl }) => {
            const result = await execa(cliPath, ['clone', repo, './cloned', ...extraArgs], {
              cwd: workDir,
              env: {
                NETLIFY_API_URL: apiUrl,
                NETLIFY_AUTH_TOKEN: 'fake-token',
                GIT_CONFIG_GLOBAL: '/dev/null',
                GIT_CONFIG_NOSYSTEM: '1',
                GIT_CONFIG_COUNT: '1',
                GIT_CONFIG_KEY_0: `url.${pathToFileURL(remoteDir).href}.insteadOf`,
                GIT_CONFIG_VALUE_0: SITE_INFO_FIXTURE.build_settings.repo_url,
                ...loggingExecaMock,
              },
              reject: false,
            })
            await cleanup()

            const clonedDir = join(workDir, 'cloned')
            const { stdout: branch } = await git(clonedDir, 'rev-parse', '--abbrev-ref', 'HEAD')
            cloneResult = {
              exitCode: result.exitCode,
              stdout: stripAnsi(result.stdout),
              stderr: stripAnsi(result.stderr),
              branch,
              isLinked: existsSync(join(clonedDir, '.netlify', 'state.json')),
            }
          },
          true,
        )
      })

      if (!cloneResult) throw new Error('The clone command did not run')
      return cloneResult
    }

    it.for([
      ['a project name', 'test-site'],
      ['a repository URL', SITE_INFO_FIXTURE.build_settings.repo_url],
    ])('checks out the given ref after cloning and before linking, given %s', async ([, repo], t) => {
      const { exitCode, stdout, stderr, branch, isLinked } = await runClone(t, repo, ['--ref', 'my-branch'])

      expect(exitCode).toBe(0)
      expect(branch).toBe('my-branch')
      expect(isLinked).toBe(true)
      expect(stderr).toContain('Checked out branch my-branch')

      const cloneIndex = stdout.indexOf('[git] clone ')
      const checkoutIndex = stdout.search(/\[git\] .*checkout /)
      const linkIndex = stdout.indexOf('Linked to test-site')
      expect(cloneIndex).toBeGreaterThan(-1)
      expect(checkoutIndex).toBeGreaterThan(cloneIndex)
      expect(linkIndex).toBeGreaterThan(checkoutIndex)
    })

    it('runs no checkout when `--ref` is not given', async (t) => {
      const { exitCode, stdout, stderr, branch, isLinked } = await runClone(t, 'test-site', [])

      expect(exitCode).toBe(0)
      expect(branch).toBe('main')
      expect(isLinked).toBe(true)
      expect(stdout).toContain('[git] clone ')
      expect(stdout).not.toMatch(/\[git\] .*(checkout|show-ref|fetch)/)
      expect(stderr).not.toMatch(/check(ed|ing) out/i)
    })

    it('fails without linking, and keeps the clone, when the ref does not exist', async (t) => {
      const { exitCode, stdout, stderr, branch, isLinked } = await runClone(t, 'test-site', ['--ref', 'nope'])

      expect(exitCode).toBe(1)
      expect(stderr).toContain('Could not find a branch, tag or commit named "nope"')
      expect(stderr).toContain('The repository was cloned to ./cloned on its default branch.')
      expect(stdout).not.toContain('Your project is ready to go!')
      expect(branch).toBe('main')
      expect(isLinked).toBe(false)
    })
  })
})
