import { homeFolderMask } from '../logging/homeFolderMask'

describe('homeFolderMask', () => {
  it('writes a macOS home as ~ in any letter case', () => {
    const mask = homeFolderMask('/Users/sam', { platform: 'darwin' })

    expect(mask('Opened /users/sam/x and /USERS/SAM/y in /Users/Sam.')).toBe(
      'Opened ~/x and ~/y in ~.',
    )
  })

  it('leaves a differently cased path alone for a Linux home', () => {
    const mask = homeFolderMask('/home/sam', { platform: 'linux' })

    expect(mask('Opened /home/Sam/x and /home/sam/y')).toBe('Opened /home/Sam/x and ~/y')
  })

  it('writes a home as ~ with a run of slashes between its folders', () => {
    const mask = homeFolderMask('/Users/sam', { platform: 'darwin' })

    expect(mask('Opened /Users//sam/x and /Users\\/sam\\/y')).toBe('Opened ~/x and ~\\/y')
  })

  it('leaves a folder that only begins with the home folder name alone in any letter case', () => {
    const mask = homeFolderMask('/Users/sam', { platform: 'darwin' })

    expect(mask('Found /users/samuel/a, /Users/SAM.old and /Users/sam here')).toBe(
      'Found /users/samuel/a, /Users/SAM.old and ~ here',
    )
  })
})
