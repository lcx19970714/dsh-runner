export function messageOf(error) {
  if (error === undefined || error === null) return "未知错误";
  if (typeof error === "string") return error;
  if (error.message) return String(error.message);
  return String(error);
}
