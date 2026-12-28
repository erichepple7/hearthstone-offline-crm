/* Remove only the retired Haven Google MCP grant; keep the CRM Gmail connection. */
(()=>{
 const sessionKey='crm_workspace_mcp_session';
 const authorizationKey='crm_workspace_mcp_authorized';
 let token='';
 try{token=JSON.parse(sessionStorage.getItem(sessionKey)||'{}').accessToken||''}catch{}
 sessionStorage.removeItem(sessionKey);
 localStorage.removeItem(authorizationKey);
 if(!token)return;
 let attempts=0;
 const revoke=()=>{
  const oauth=window.google?.accounts?.oauth2;
  if(!oauth?.revoke)return false;
  oauth.revoke(token,()=>{});
  token='';
  return true;
 };
 if(!revoke()){
  const timer=setInterval(()=>{
   attempts++;
   if(revoke()||attempts>=40)clearInterval(timer);
  },250);
 }
})();
