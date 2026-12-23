import { describe, it, expect } from 'vitest'
import { render, screen } from '@testing-library/react'
import { QualityScore } from '../../../renderer/components/workspace/QualityScore'

describe('QualityScore', () => {
  it('renders score number', () => {
    render(<QualityScore score={85} />)
    expect(screen.getByText('85')).toBeInTheDocument()
  })

  it('clamps score to 0-100', () => {
    const { rerender } = render(<QualityScore score={150} />)
    expect(screen.getByText('100')).toBeInTheDocument()

    rerender(<QualityScore score={-10} />)
    expect(screen.getByText('0')).toBeInTheDocument()
  })

  it('has accessible label', () => {
    render(<QualityScore score={75} />)
    expect(screen.getByRole('img', { name: /Quality score: 75/ })).toBeInTheDocument()
  })

  it('shows green styling for score >= 80', () => {
    const { container } = render(<QualityScore score={90} />)
    expect(container.firstChild).toHaveClass('text-green-400')
  })

  it('shows yellow styling for score 50-79', () => {
    const { container } = render(<QualityScore score={65} />)
    expect(container.firstChild).toHaveClass('text-yellow-400')
  })

  it('shows red styling for score < 50', () => {
    const { container } = render(<QualityScore score={30} />)
    expect(container.firstChild).toHaveClass('text-red-400')
  })

  it('includes fix cycles in tooltip when provided', () => {
    const { container } = render(<QualityScore score={80} fixCycles={2} />)
    expect((container.firstChild as HTMLElement).title).toContain('Fix cycles: 2')
  })
})
