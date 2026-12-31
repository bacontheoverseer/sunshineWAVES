export default function Footer() {
  return (
    <div class="footer">
      <div id="stuff">
        <a
          href="#status"
          id="footer-status-link"
          class="footer-status-link"
          title="View live server status"
          onClick={(e) => {
            e.preventDefault();
            window.dispatchEvent(new CustomEvent("sunshine:open-status"));
          }}
        >
          <span class="footer-status-dot" aria-hidden="true"></span>
          <span>status</span>
        </a>
      </div>
      <div id="cute">
        <a>celebrating 2 years!</a>
      </div>
    </div>
  );
}
