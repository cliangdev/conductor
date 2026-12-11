import chalk from 'chalk'

export function printNextSteps(): void {
  console.log()
  console.log(chalk.bold('Next steps:'))
  console.log()
  console.log(`  1. Open Claude Code in this directory`)
  console.log(`  2. Create your first PRD       ${chalk.cyan('/conductor:prd')}`)
  console.log()
  console.log(`  ${chalk.cyan('conductor start')} is optional: run it only to take self-hosted workflow jobs or web renders on this machine.`)
  console.log()
}
