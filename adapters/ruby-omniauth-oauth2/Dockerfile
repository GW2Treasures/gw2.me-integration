FROM ruby:4.0.10@sha256:cac7ef0b451e3e19621bc7991f8dd0dd045f4ee57fe208ffbd2e23a9cfc38d49 AS build
WORKDIR /app
COPY Gemfile Gemfile.lock ./
RUN bundle config set --local frozen true && bundle install

FROM ruby:4.0.10-slim@sha256:a8dbaa17068941812c9eeee3cfccf8ee4e46ca862eb70edf12659bc261b49f57
WORKDIR /app
COPY --from=build /usr/local/bundle /usr/local/bundle
COPY Gemfile Gemfile.lock app.rb ./
ENV APP_ENV=production
CMD ["bundle", "exec", "ruby", "app.rb"]
