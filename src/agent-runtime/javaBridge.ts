export interface JavaBridge {
  readonly available: boolean;
  perform(callback: () => void): void;
}

// The bundler replaces this file with the frida-java-bridge of the project if a test file uses it.
export const Java: JavaBridge | undefined = undefined;
