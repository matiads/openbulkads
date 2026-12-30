import { MetaError } from "./meta-core";

type Send = (token: string, path: string, params?: Record<string, any>, method?: string) => Promise<any>; // eslint-disable-line @typescript-eslint/no-explicit-any

// Meta lists a Page's lead forms only with that Page's own token. It is requested when needed,
// kept in memory for this caller alone, and never returned: whoever asks only gets the forms.
export function withPageToken(send: Send, userToken: string) {
  const pages = new Map<string, Promise<string>>();
  const pageToken = (page: string) => {
    let token = pages.get(page);
    if (!token) {
      token = send(userToken, page, { fields: "access_token" }).then((v) => {
        if (!v?.access_token) throw new MetaError("La conexión de Meta no puede ver los formularios de esta Página. La persona conectada tiene que poder anunciar en la Página y el token necesita pages_show_list, pages_read_engagement y pages_manage_ads.", 403);
        return String(v.access_token);
      });
      token.catch(() => pages.delete(page));
      pages.set(page, token);
    }
    return token;
  };
  return async (path: string, params: Record<string, any> = {}, method = "GET") => { // eslint-disable-line @typescript-eslint/no-explicit-any
    const page = method === "GET" ? path.match(/^(\d+)\/leadgen_forms$/)?.[1] : undefined;
    return send(page ? await pageToken(page) : userToken, path, params, method);
  };
}
