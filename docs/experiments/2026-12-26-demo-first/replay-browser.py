"""Run against an isolated HTTP server on loopback. No external URLs are allowed."""
import argparse, json, threading, os
from functools import partial
from pathlib import Path
from urllib.parse import urlsplit
from tempfile import TemporaryDirectory
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from playwright.sync_api import sync_playwright
ap=argparse.ArgumentParser()
ap.add_argument("site",type=Path); ap.add_argument("out",type=Path); ap.add_argument("--expect-fixed",action="store_true")
a=ap.parse_args(); a.out.mkdir(parents=True,exist_ok=True)
class Quiet(SimpleHTTPRequestHandler):
    def log_message(self,*args): pass
mount=TemporaryDirectory()
(Path(mount.name)/"NavSentinel").symlink_to(a.site.resolve(),target_is_directory=True)
sv=ThreadingHTTPServer(("127.0.0.1",0),partial(Quiet,directory=mount.name))
threading.Thread(target=sv.serve_forever,daemon=True).start()
origin="http://127.0.0.1:"+str(sv.server_port)
entry=origin+"/NavSentinel/"
def active(p):
    return p.evaluate("""() => {const e=document.activeElement;return e.tagName==='INPUT'?(e.closest('label')?.innerText||e.name).trim().slice(0,80):e.tagName==='BODY'?'body':(e.id||e.innerText.trim()).slice(0,80)}""")
def tabs_until(p,label,cap=25):
    trace=[]
    for _ in range(cap):
        p.keyboard.press("Tab"); trace.append(active(p))
        if trace[-1]==label:return trace
    raise AssertionError({"wanted":label,"got":trace})
def screenshot(p,name):
    p.screenshot(path=str(a.out/(name+".png")),animations="disabled")
def el_ok(p,selector):
    return p.locator(selector).count()>0 and p.locator(selector).first.is_visible()
results=[]; failures=[]
with sync_playwright() as pw:
    br=pw.chromium.launch(executable_path=os.getenv("CHROMIUM_PATH"),headless=True)
    for label,w,h in [("desktop",1440,900),("mobile",390,844),("narrow",320,740)]:
        ctx=br.new_context(viewport={"width":w,"height":h},reduced_motion="reduce",device_scale_factor=1)
        external=[]; errors=[]
        def route(r):
            if r.request.url.startswith(origin+"/"):r.continue_()
            else:external.append(r.request.url); r.abort()
        ctx.route("**/*",route)
        p=ctx.new_page();p.on("pageerror",lambda err:errors.append(str(err)))
        p.goto(entry);p.evaluate("document.fonts.ready")
        def width():return p.evaluate("document.documentElement.scrollWidth-innerWidth")
        navlinks=p.locator("nav[aria-label=Primary] a").all_inner_texts()
        hero=p.locator(".cover .actions a").all_inner_texts()
        target=p.locator(".cover .actions a").first.get_attribute("href")
        bounds=p.locator(".cover .actions a").first.bounding_box()
        primary_y=int(bounds["y"]); above_fold=bounds["y"]+bounds["height"]<=h
        result={"primary_top_px":primary_y,"primary_fully_in_initial_viewport":above_fold,"viewport":label,"dimensions":[w,h],"nav":navlinks,"hero":hero,"primary_href":target,"overflow":width()}
        if label!="narrow":screenshot(p,label+"-landing")
        # Begin at the real entry point. Use Tab, Enter and Space only, no scripted UI clicks.
        landing_name="Demo" if "Demo" in navlinks else hero[0]
        result["initial_tab_route"]=tabs_until(p,landing_name);p.keyboard.press("Enter")
        result["first_destination"]=urlsplit(p.url).fragment;result["focus_on_arrival"]=active(p)
        if urlsplit(p.url).fragment!="demo":
            p.goto(entry)
        # On base no direct link exists; discover the illustration by tabbing past the other sections.
        result["to_ticket_tabs"]=tabs_until(p,"Open my ticket")
        p.keyboard.press("Space"); p.keyboard.press("Tab"); result["next_control"]=active(p)
        if result["next_control"]=="Allow":p.keyboard.press("Space")
        result["completed_illustration"]=el_ok(p,".after") and el_ok(p,".done")
        if result["completed_illustration"]:
            p.keyboard.press("Shift+Tab"); result["reverse_next_control"]=active(p)
            if active(p)=="Try it again":p.keyboard.press("Enter")
            result["reset_to_start"]=el_ok(p,".one") and not el_ok(p,".after")
        p.goto(entry)
        tabs_until(p,hero[0]);p.keyboard.press("Enter")
        result["hero_destination"]=urlsplit(p.url).fragment
        p.goto(entry)
        setup_text="Developer setup (Chrome)" if "Developer setup (Chrome)" in hero else hero[0]
        result["to_setup_tabs"]=tabs_until(p,setup_text);p.keyboard.press("Enter")
        result["setup_target"]=urlsplit(p.url).fragment;result["setup_focus"]=active(p)
        setup=p.locator("#install").inner_text()
        result["setup_contract"]={x:x in setup for x in ["Chrome 119","Git","Node.js","npm ci","npm run build","extension/dist","Heedline card","Remove"]}
        p.goto(entry+"privacy.html"); privacy_demo=p.locator('nav[aria-label="Primary"] a[href="./#demo"]')
        result["privacy_route"]=None
        if privacy_demo.count():
            tabs_until(p,"Demo");p.keyboard.press("Enter");p.wait_for_url("**/NavSentinel/#demo");result["privacy_route"]=urlsplit(p.url).path+"#"+urlsplit(p.url).fragment
        result["page_errors"]=errors;result["external_requests"]=external
        result["chromium"]=br.version
        if a.expect_fixed:
            for check,val in {"direct_demo":target=="#demo" and result["hero_destination"]=="demo","direct_keyboard_route":result["first_destination"]=="demo" and result["focus_on_arrival"]=="demo" and len(result["to_ticket_tabs"])==1,"privacy_route":result["privacy_route"]=="/NavSentinel/#demo","keyboard_completed":result["completed_illustration"],"keyboard_replayed":result.get("reset_to_start"),"setup":all(result["setup_contract"].values()) and result["setup_focus"]=="install","width":not result["overflow"],"local_only":not external and not errors}.items():
                if not val:failures.append((label,check))
        results.append(result);ctx.close()
    br.close()
sv.shutdown();mount.cleanup()
(a.out/"results.json").write_text(json.dumps(results,indent=2)+"\n")
for r in results: print(r["viewport"],r["hero"],r["first_destination"],len(r["to_ticket_tabs"]),r["completed_illustration"],r.get("reset_to_start"),r["overflow"])
if failures: raise SystemExit("Failed: "+str(failures))
