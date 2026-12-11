import { useState, type FormEvent } from 'react'
import type { useCloudLibrary } from './cloud'

export default function AccountPanel({ account, onRestore }: {
  account: ReturnType<typeof useCloudLibrary>
  onRestore: () => void
}) {
  const [registering, setRegistering] = useState(false)
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [code, setCode] = useState('')
  const [error, setError] = useState('')
  const [pending, setPending] = useState(false)

  async function run(action: () => Promise<void>) {
    if (pending) return
    setPending(true)
    setError('')
    try { await action() }
    catch (cause) { setError(cause instanceof Error ? cause.message : '操作を完了できませんでした。') }
    finally { setPending(false) }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    void run(async () => {
      await account.signIn(username, password, registering ? code : undefined)
      setPassword('')
      setCode('')
    })
  }

  if (account.checking) return <div className="sheet-body" role="status">マイページを確認中…</div>
  return account.cloud ? (
    <div className="sheet-body">
      <p><strong>{account.cloud.username}</strong></p>
      <p>{account.online ? `${account.cloud.library.tickets.length}件のチケットを同期しています。` : '同期できません。接続を確認してください。'}</p>
      {error && <p className="danger" role="alert">{error}</p>}
      <button className="primary-button" disabled={pending} onClick={onRestore}>バックアップを復元</button>
      <button className="secondary-button" disabled={pending} onClick={() => void run(account.sync)}>今すぐ同期</button>
      <button className="secondary-button" disabled={pending} onClick={() => void run(account.signOut)}>ログアウト</button>
    </div>
  ) : (
    <form className="sheet-body trip-form" onSubmit={submit}>
      <p>{registering ? '合言葉を入力して、新しいアカウントを作成します。' : 'ログインして端末間でチケットを同期します。'}</p>
      <label>ID<input className="form-control" autoComplete="username" value={username} onChange={event => setUsername(event.target.value)} required maxLength={32} /></label>
      <label>パスワード<input className="form-control" type="password" autoComplete={registering ? 'new-password' : 'current-password'}
        value={password} onChange={event => setPassword(event.target.value)} required maxLength={128} /></label>
      {registering && <label>合言葉<input className="form-control" type="password" autoComplete="off" value={code} onChange={event => setCode(event.target.value)} required /></label>}
      {error && <p className="danger" role="alert">{error}</p>}
      <button className="primary-button" type="submit" disabled={pending}>{registering ? 'アカウントを作成' : 'ログイン'}</button>
      <button className="secondary-button" type="button" disabled={pending} onClick={() => {
        setRegistering(!registering)
        setError('')
        setPassword('')
        setCode('')
      }}>{registering ? 'ログインへ戻る' : '新規登録'}</button>
    </form>
  )
}
