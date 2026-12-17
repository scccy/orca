export function createMacAppActivationHandler(options: {
  requestActivation: () => void
}): () => void {
  return () => {
    // Activation also has to reveal a hidden background-login window.
    options.requestActivation()
  }
}
