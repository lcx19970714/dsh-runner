import { PLUGIN_NAME } from './constants.js';

export function rpcError(code, message, details) {
  var error = new Error(message);
  error.code = code;
  error.details = details;
  return error;
}

export function createRpc(connection) {
  return async function rpc(endpoint, payload = {}) {
    const result = await connection.rpc.call('/api', PLUGIN_NAME + '/' + endpoint, payload);
    if (!result.ok) {
      const {code, message, details} = result.error;
      throw rpcError(code, message, details);
    }
    return result.value;
  };
}
