import { useEffect, useId, useRef, type ReactNode } from 'react'
import { X } from 'lucide-react'

export default function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null)
  const id = useId()
  const close = useRef(onClose)
  close.current = onClose
  useEffect(() => {
    const dialog = ref.current
    dialog?.showModal()
    return () => dialog?.close()
  }, [])
  return (
    <dialog ref={ref} className="sheet" aria-labelledby={id}
      onCancel={event => { event.preventDefault(); close.current() }}
      onClick={event => { if (event.target === event.currentTarget) onClose() }}>
      <div className="sheet-inner">
        <span className="sheet-grab" aria-hidden="true" />
        <header className="sheet-header"><h2 id={id}>{title}</h2><button className="icon-button sheet-close" aria-label="閉じる" onClick={onClose}><X size={19} /></button></header>
        {children}
      </div>
    </dialog>
  )
}
