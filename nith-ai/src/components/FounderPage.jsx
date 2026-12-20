import StarkAssistant from './StarkAssistant';
import { ArrowUpRight, Globe2 } from 'lucide-react';

export default function FounderPage({ onBack }) {
  return (
    <main className="founder-page flex-1 overflow-y-auto">
      <div className="founder-content">
        <div className="founder-back-row">
          <button type="button" className="founder-back" onClick={onBack}>
            <span aria-hidden="true">←</span> Back to chat
          </button>
        </div>

        <section className="founder-hero">
          <div className="founder-copy">
            <div className="founder-eyebrow"><span>THE PERSON BEHIND NITH AI</span><i /></div>
            <p className="founder-role">FOUNDER · BUILDER · ENGINEER</p>
            <h1>Nithin A</h1>
            <p className="founder-tagline">
              An engineering student and builder, passionate about creating useful
              technology at the intersection of AI, engineering and real-world problem solving.
            </p>
            <div className="founder-links">
              <a href="https://www.linkedin.com/in/nithina6385100537/" target="_blank" rel="noreferrer">
                <span className="linkedin-mark">in</span> Connect on LinkedIn <ArrowUpRight size={17} />
              </a>
              <a href="https://nithinaportfolio.netlify.app/" target="_blank" rel="noreferrer">
                <Globe2 size={18} /> Explore portfolio <ArrowUpRight size={17} />
              </a>
            </div>
          </div>

          <div className="founder-portrait-wrap">
            <img
              className="founder-portrait"
              src="/founder-portrait-design.png"
              alt="Nithin A, founder of Nith AI"
            />
          </div>
        </section>

        <article className="founder-blog" aria-labelledby="founder-blog-title">
          <header className="founder-blog-header">
            <p className="founder-blog-kicker">THE STORY OF NITH AI</p>
            <h2 id="founder-blog-title">Nith AI: Building a Smarter, More Accessible AI Experience</h2>
            <p className="founder-blog-deck">
              An independent journey towards making artificial intelligence more personal, practical and accessible.
            </p>
          </header>

          <div className="founder-blog-body">
            <p>
              Artificial Intelligence is transforming the way we learn, work, communicate and solve problems. What once
              seemed like technology from the future is now becoming part of our everyday lives.
            </p>
            <p>But I had a question:</p>
            <p className="founder-blog-question">
              <strong>What if I could build my own AI assistant?</strong>
            </p>
            <p>
              Not simply another application that uses artificial intelligence, but a product that represents my own
              vision of how people should interact with AI. That thought became the beginning of <strong>Nith AI.</strong>
            </p>

            <section>
              <h3>The Idea Behind Nith AI</h3>
              <p>
                Nith AI started as an independent project driven by curiosity, experimentation and a passion for
                technology.
              </p>
              <p>
                The goal was simple: create an AI assistant that makes everyday interactions with artificial
                intelligence easier and more accessible.
              </p>
              <p>
                From answering questions and assisting with coding to supporting writing, brainstorming and learning,
                Nith AI is designed to bring useful AI capabilities into one simple experience.
              </p>
              <p>I wanted to move beyond simply using existing AI products and understand what it takes to build one.</p>
            </section>

            <section>
              <h3>More Than Just an AI Chatbot</h3>
              <p>Nith AI is not just about generating responses.</p>
              <p>It represents an ongoing journey of learning, building, experimenting and improving.</p>
              <p>The platform is being developed with a focus on:</p>
              <ul>
                <li><strong>Simplicity:</strong> An intuitive interface that makes interacting with AI easy.</li>
                <li><strong>Accessibility:</strong> Making AI assistance available through a simple web experience.</li>
                <li><strong>Productivity:</strong> Helping users with everyday questions, ideas and tasks.</li>
                <li><strong>Innovation:</strong> Continuously exploring new possibilities in artificial intelligence.</li>
                <li><strong>User Experience:</strong> Building a clean, modern and practical environment.</li>
              </ul>
            </section>

            <section>
              <h3>Built Through Curiosity and Engineering</h3>
              <p>
                Behind Nith AI is a genuine interest in artificial intelligence, software engineering and product
                development.
              </p>
              <p>
                As an Electronics and Communication Engineering student, I have always been interested in exploring
                how technology can solve real-world problems.
              </p>
              <p>
                Building Nith AI has provided an opportunity to explore AI integration, backend development, frontend
                engineering, deployment and the challenges involved in bringing a software product to life.
              </p>
              <p>Every feature, improvement and experiment contributes to the larger vision.</p>
            </section>

            <section>
              <h3>Our Vision</h3>
              <p>We believe artificial intelligence should become a practical companion in everyday life.</p>
              <p>Our vision is to keep developing Nith AI into a more capable, accessible and useful AI platform.</p>
              <p>This is only the beginning. There is a lot more to explore, build and improve.</p>
            </section>

            <section>
              <h3>A Personal Project. A Bigger Vision.</h3>
              <p>
                Nith AI began with one question: <em>Why just use AI when you can learn to build it?</em>
              </p>
              <p>Today, that question has become a product and a continuous learning journey.</p>
              <p>We invite you to explore Nith AI, experience the platform and be part of its journey.</p>
            </section>
          </div>

          <footer className="founder-blog-signoff">
            <p className="founder-blog-manifesto">Built with curiosity. Driven by innovation. Designed for possibilities.</p>
            <p className="founder-blog-welcome">Welcome to Nith AI.</p>
            <p className="founder-blog-signature">
              <strong>— Nithin A</strong>
              <span>Founder, Nith AI</span>
            </p>
          </footer>
        </article>

        <div className="mt-8">
          <StarkAssistant />
        </div>

        <footer className="founder-footer">
          <span>BUILT WITH CURIOSITY.</span>
          <span>NITH AI <b>·</b> {new Date().getFullYear()}</span>
        </footer>
      </div>
    </main>
  );
}
