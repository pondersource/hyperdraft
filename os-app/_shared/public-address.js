// A Solid server can only tell about a page that is there already, so rs.js fails
// for the home page and for a page that was not sent yet. Its address is known,
// and rs.js makes a page public when it sends it.
export function answerForNewPages(wrap) {
  const permalink = wrap.Public.ZDRStoragePermalink;
  wrap.Public.ZDRStoragePermalink = async function(path) {
    try {
      return await permalink(path);
    } catch (error) {
      const client = wrap.ZDRStorageClient();
      if (client.backend !== 'solid') throw error;
      return client.solid.getFileURL('/public/wikiavec/' + path.replace(/^\//, ''));
    }
  };
}
